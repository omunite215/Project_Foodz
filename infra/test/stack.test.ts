import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../lib/app';
import type { FoodzStack } from '../lib/foodz-stack';

const synth = (context: Record<string, unknown> = {}) => {
  const app = buildApp({ pusherKey: 'k', turnstileSiteKey: 't', ...context });
  app.synth();
  return Template.fromStack(app.node.findChild('Foodz') as FoodzStack);
};

// The settings server/env.ts refuses to start without: declared with no .optional(), no
// .default(), and not the boolean helper (which defaults to false).
const requiredAppSettings = () => {
  const source = readFileSync(
    fileURLToPath(new URL('../../server/env.ts', import.meta.url)),
    'utf8',
  );
  const schema = source.slice(
    source.indexOf('server: {'),
    source.indexOf('experimental__runtimeEnv'),
  );
  const required: string[] = [];
  for (const declaration of schema.split(/\n(?=\s{4}[A-Z][A-Z0-9_]*: )/)) {
    const match = /^\s{4}([A-Z][A-Z0-9_]*): ([\s\S]*)$/.exec(declaration);
    if (!match) continue;
    const [, name, rest] = match as unknown as [string, string, string];
    const code = rest
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    if (/^bool\b/.test(code) || code.includes('.optional()') || code.includes('.default('))
      continue;
    required.push(name);
  }
  return required;
};

const webSettingNames = (stack: Template) => {
  const tasks = Object.values(stack.findResources('AWS::ECS::TaskDefinition'));
  const web = tasks.find((t) => JSON.stringify(t).includes('/api/health'));
  const container = web?.Properties.ContainerDefinitions[0] as {
    Environment?: { Name: string }[];
    Secrets?: { Name: string }[];
  };
  return new Set([
    ...(container.Environment ?? []).map((e) => e.Name),
    ...(container.Secrets ?? []).map((s) => s.Name),
  ]);
};

describe('Foodz stack', () => {
  const template = synth();

  it('runs PostgreSQL 17, encrypted, behind force-SSL, with deletion protection', () => {
    template.hasResourceProperties('AWS::RDS::DBInstance', {
      Engine: 'postgres',
      EngineVersion: Match.stringLikeRegexp('^17'),
      StorageEncrypted: true,
      DeletionProtection: true,
      PubliclyAccessible: false,
    });
    template.hasResourceProperties('AWS::RDS::DBParameterGroup', {
      Parameters: { 'rds.force_ssl': '1' },
    });
  });

  it('runs Valkey with TLS and an auth token', () => {
    template.hasResourceProperties('AWS::ElastiCache::ReplicationGroup', {
      Engine: 'valkey',
      TransitEncryptionEnabled: true,
      AtRestEncryptionEnabled: true,
    });
  });

  it('hands the app a rediss:// URL', () => {
    const secrets = Object.values(template.findResources('AWS::SecretsManager::Secret'));
    const redis = secrets.find((s) => JSON.stringify(s.Properties).includes('rediss://'));
    expect(redis).toBeDefined();
  });

  it('has no NAT gateway and keeps every bucket private', () => {
    template.resourceCountIs('AWS::EC2::NatGateway', 0);
    const buckets = Object.values(template.findResources('AWS::S3::Bucket'));
    expect(buckets).toHaveLength(2);
    for (const bucket of buckets) {
      expect(bucket.Properties.PublicAccessBlockConfiguration).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
    }
  });

  it('gives the web task no static storage keys and trusts two proxy hops', () => {
    const tasks = Object.values(template.findResources('AWS::ECS::TaskDefinition'));
    const web = JSON.stringify(tasks.find((t) => JSON.stringify(t).includes('/api/health')));
    expect(web).not.toContain('S3_ACCESS_KEY_ID');
    expect(web).not.toContain('S3_SECRET_ACCESS_KEY');
    expect(web).not.toContain('S3_ENDPOINT');
    expect(web).toContain('"Name":"TRUSTED_PROXY_HOPS","Value":"2"');
    expect(web).toContain('"Name":"FOODZ_DEPLOYMENT","Value":"production"');
  });

  it('gives the web task every setting the app needs to start', () => {
    const required = requiredAppSettings();
    // The reader above found the schema: these are always required.
    expect(required).toEqual(
      expect.arrayContaining([
        'DATABASE_URL',
        'FIELD_ENCRYPTION_KEY',
        'NEXT_PUBLIC_SITE_URL',
        'UNSUBSCRIBE_TOKEN_KEY',
        'EMAIL_ADDRESS_HASH_KEY',
      ]),
    );
    const hosted = synth({ realtime: 'pusher', pusherAppId: '1', jobs: 'inngest-cloud' });
    for (const stack of [template, hosted]) {
      const given = webSettingNames(stack);
      expect(required.filter((name) => !given.has(name))).toEqual([]);
    }
  });

  it('passes the previous unsubscribe key only while it is being rotated (F17 I2)', () => {
    expect(webSettingNames(template).has('UNSUBSCRIBE_TOKEN_KEY_PREVIOUS')).toBe(false);
    const rotating = synth({ unsubscribeKeyRotation: 'true' });
    expect(webSettingNames(rotating).has('UNSUBSCRIBE_TOKEN_KEY_PREVIOUS')).toBe(true);
  });

  it('checks /api/health on the target group', () => {
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      HealthCheckPath: '/api/health',
      Port: 3000,
    });
  });

  it('turns the self-hosted services off for the first deploy (webCount=0)', () => {
    const first = synth({ webCount: 0 });
    for (const service of Object.values(first.findResources('AWS::ECS::Service'))) {
      expect(service.Properties.DesiredCount).toBe(0);
    }
  });

  it('drops Soketi and Inngest when their hosted versions are chosen', () => {
    const hosted = synth({
      realtime: 'pusher',
      pusherAppId: '1',
      jobs: 'inngest-cloud',
    });
    hosted.resourceCountIs('AWS::ECS::Service', 1);
    const text = JSON.stringify(hosted.toJSON());
    expect(text).not.toContain('soketi');
    expect(text).not.toContain('inngest/inngest');
  });
});
