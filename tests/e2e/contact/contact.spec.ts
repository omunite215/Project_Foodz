import type { Page } from '@playwright/test';
import {
  expect,
  expectNoAxeViolations,
  open,
  signInDemoAdmin,
  STAFF,
  test,
} from '../admin/support';
import { signUp } from '../account/support';
import { hydrated, signInStaff } from '../promotions/support';

/*
 * F14 (projects `contact-375` and `contact-1440`): the contact form as a guest and signed in,
 * its field errors and sent state; the inbox as support (find, take, reply, undo, note, close),
 * the kitchen's gate and the demo admin's read-only list. With axe on every screen.
 */

const MESSAGE = 'Does the japchae have sesame oil in it? My son is allergic to sesame seeds.';

async function sendAsGuest(page: Page, email: string) {
  await open(page, '/contact?topic=allergies');
  await page.getByLabel('Name').fill('Ana Lima');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Message' }).fill(MESSAGE);
  await page.getByRole('button', { name: 'Send message' }).click();
  const thanks = page.getByRole('heading', { name: 'Thanks, Ana. We got your message.' });
  await expect(thanks).toBeVisible({ timeout: 30_000 });
  await expect(thanks).toBeFocused();
}

test('a guest sends an allergy question and gets a reference', async ({ page }) => {
  await open(page, '/contact?topic=allergies');
  await expect(page.getByRole('heading', { level: 1, name: 'Contact us' })).toBeVisible();
  await expect(page.getByLabel('What is it about?')).toHaveValue('allergies');
  await expect(page.getByText('About to order?')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Other ways to reach us' })).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByLabel('Name')).toBeFocused();
  await expect(page.getByText('Enter your name.')).toBeVisible();
  await expect(page.getByText('Tell us a bit more: at least 20 characters.')).toBeVisible();
  await expectNoAxeViolations(page);

  await sendAsGuest(page, `ana-${Date.now()}@example.com`);
  await expect(page.getByText(/Your reference is \d{4,}/)).toBeVisible();
  await expect(page.getByText('We answer allergy questions first')).toBeVisible();
  await expectNoAxeViolations(page);
});

test('an order question asks for the order number; other topics never do', async ({ page }) => {
  await open(page, '/contact');
  await expect(page.getByLabel('Order number')).toHaveCount(0);
  await page.getByLabel('What is it about?').selectOption('order');
  await expect(page.getByLabel(/Order number/)).toBeVisible();
  await page.getByLabel(/Order number/).fill('12');
  await page.getByLabel('Name').fill('Bo Park');
  await page.getByLabel('Email').fill('bo@example');
  await page
    .getByRole('textbox', { name: 'Message' })
    .fill('My order arrived without the rice. Please help.');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByLabel('Email')).toBeFocused();
  await expect(page.getByText('Order numbers are 3 to 10 letters and digits')).toBeVisible();
  await page.getByLabel('What is it about?').selectOption('feedback');
  await expect(page.getByLabel(/Order number/)).toHaveCount(0);
});

test('a signed-in customer sends with their account email', async ({ page }) => {
  // A fresh account each run: an address may send 5 messages a day.
  const { email } = await signUp(page, { name: 'Maya Lopez' });
  await open(page, '/contact');
  await expect(page.getByRole('form', { name: 'Contact form' }).getByText(email)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Email' })).toHaveCount(0);
  await expect(page.getByLabel('Name')).toHaveValue('Maya Lopez');
  await page.getByLabel('What is it about?').selectOption('feedback');
  await page
    .getByRole('textbox', { name: 'Message' })
    .fill('The tteokbokki last night was the best we have had.');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText(`We'll reply to ${email}`)).toBeVisible({ timeout: 30_000 });
  await expectNoAxeViolations(page);
});

test('the kitchen gets the gate and no message', async ({ page }) => {
  await signInStaff(page, STAFF.kitchen, '/admin/messages');
  await expect(
    page.getByRole('heading', { name: "You don't have access to this page" }),
  ).toBeVisible();
  await expectNoAxeViolations(page);
});

test('the demo admin reads the inbox with every change shut', async ({ page }) => {
  await signInDemoAdmin(page, '/admin/messages');
  await hydrated(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Messages' })).toBeVisible();
  await expect(page.getByText('Read-only in the demo').first()).toBeVisible();
  await expectNoAxeViolations(page);
});

test('support finds a message, takes it, replies, undoes, notes and closes it', async ({
  page,
}) => {
  const email = `inbox-${Date.now()}@example.com`;
  await sendAsGuest(page, email);
  await page.context().clearCookies();

  await signInStaff(page, STAFF.support, '/admin/messages');
  await expect(page.getByRole('heading', { level: 1, name: 'Messages' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search messages' }).fill(email);
  await page.getByRole('searchbox', { name: 'Search messages' }).press('Enter');
  const link = page.getByRole('link', { name: /from Ana Lima/ }).filter({ visible: true });
  await expect(link).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByText('Allergies · urgent').filter({ visible: true })).toBeVisible();
  await expectNoAxeViolations(page);

  await link.click();
  await expect(page).toHaveURL(/\/admin\/messages\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: /^Message \d+$/ })).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 2, name: 'Ana Lima', exact: true }),
  ).toBeVisible();
  await hydrated(page);
  await expect(page.getByText(MESSAGE)).toBeVisible();
  await expect(page.getByText('Nobody is working on this message yet.')).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByRole('button', { name: 'Take', exact: true }).click();
  await expect(page.getByText("You're working on this message.").first()).toBeVisible();

  const reply = 'Hi Ana, our japchae has sesame oil and seeds, so it is not safe for your son.';
  await page.getByRole('textbox', { name: 'Your reply' }).fill(reply);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText(/Sending in \d+ seconds?/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Your reply' })).toHaveValue('');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('textbox', { name: 'Your reply' })).toHaveValue(reply);
  await expect(page.getByText(/Sending in/)).toHaveCount(0);

  await page.getByRole('textbox', { name: 'Note' }).fill('Called her back as well.');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByText('Called her back as well.')).toBeVisible();
  await expect(page.getByText('Staff note')).toBeVisible();

  await page.getByRole('button', { name: 'Close', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Close this message?' });
  await expect(dialog).toBeVisible();
  await expectNoAxeViolations(page);
  await dialog.getByLabel('No answer needed').check();
  await dialog.getByRole('button', { name: 'Close message' }).click();
  await expect(page.getByText('Closed · No answer needed').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await expect(page.getByText(/Closed by .+ · No answer needed/)).toBeVisible();
  await expectNoAxeViolations(page);
});

test('an unknown message is not found', async ({ page }) => {
  await signInStaff(page, STAFF.support, '/admin/messages');
  await open(page, '/admin/messages/00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('heading', { name: 'Message not found' })).toBeVisible();
  await expectNoAxeViolations(page);
});

test('support reads the shared reviews; the kitchen gets the gate', async ({ page }) => {
  await signInStaff(page, STAFF.support, '/admin/reviews');
  await expect(page.getByRole('heading', { level: 1, name: 'Reviews' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Reviews' })).toBeVisible();
  await expectNoAxeViolations(page);
  await page.context().clearCookies();
  await signInStaff(page, STAFF.kitchen, '/admin/reviews');
  await expect(
    page.getByRole('heading', { name: "You don't have access to this page" }),
  ).toBeVisible();
});
