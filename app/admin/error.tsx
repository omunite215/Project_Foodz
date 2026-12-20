'use client';

import { ServerError } from '@/components/states/server-error';

/** A staff page failed to render: the same illustrated 500, with a way back to the dashboard. */
export default function AdminError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="mx-auto w-full max-w-md px-4 py-16 md:py-24">
      <ServerError
        error={error}
        retry={retry}
        homeHref="/admin"
        homeLabel="Back to the dashboard"
      />
    </div>
  );
}
