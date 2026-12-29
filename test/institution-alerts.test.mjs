import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import test from 'node:test';
import { AlertsController } from '../apps/api/dist/modules/alerts/alerts.controller.js';
import { subscriptionSchema } from '../apps/api/dist/modules/alerts/channels.js';
import { deliver } from '../apps/api/dist/modules/alerts/dispatch.js';

const keys = {
  auth: randomBytes(16).toString('base64url'),
  p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
};
const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/example', keys };
const limiter = { consume: async () => ({ allowed: true }) };
test('only accepts HTTPS browser push services and valid subscription keys', () => {
  assert.ok(subscriptionSchema.safeParse(subscription).success);
  for (const endpoint of [
    'https://example.org/',
    'https://fcm.googleapis.com.example.org/fcm/send/a',
    'https://fcm.googleapis.com:3000/fcm/send/a',
    'http://fcm.googleapis.com/fcm/send/a',
    'https://fcm.googleapis.com/',
  ]) {
    assert.equal(subscriptionSchema.safeParse({ endpoint, keys }).success, false);
  }
  assert.equal(
    subscriptionSchema.safeParse({ ...subscription, keys: { ...keys, auth: '' } }).success,
    false,
  );
});

test('no default or duplicate institution subscriptions, no reading another device with a URL alone', async () => {
  const ctrl = new AlertsController(
    {
      alertSubscription: {
        findUnique: async () => ({ credentials: { ...keys, auth: 'different' } }),
      },
    },
    limiter,
  );
  const id = 'a2d21603-2ab8-4c53-a5d5-52ecd4e1439d';
  for (const institutions of [[], [id, id], ['*']]) {
    await assert.rejects(ctrl.push({ action: 'save', subscription, institutions }, 'test'), {
      status: 400,
    });
  }
  await assert.rejects(ctrl.push({ action: 'read', subscription }, 'test'), { status: 400 });
});

test('the delivery requires a current official publication and an earlier opt-in to that institution', async () => {
  const reviewedAt = new Date();
  const job = { subscriptionId: 'sub', processId: 'process', attempts: 1 };
  const record = {
    institutionId: 'matched',
    referenceUrl: 'https://example.edu.br/a',
    institution: { acronym: 'School', sources: [{ allowedDomain: { host: 'example.edu.br' } }] },
    reviewDecisions: [{ reviewedAt }],
  };
  let subscribed = true;
  const db = {
    alertDelivery: { updateMany: async () => {} },
    selectionProcess: {
      findFirst: async ({ where }) => {
        assert.equal(where.publicationStatus, 'PUBLICADO');
        assert.equal(where.ingestionState, 'VERIFIED');
        return record;
      },
    },
    alertSubscription: {
      findFirst: async ({ where }) => {
        assert.deepEqual(where.interests.some, {
          institutionId: 'matched',
          since: { lt: reviewedAt },
        });
        return subscribed ? { channel: 'push' } : null;
      },
    },
  };
  let sent = 0;
  const send = async () => {
    sent++;
  };
  assert.equal(await deliver(db, job, send), 'sent');
  subscribed = false;
  assert.equal(await deliver(db, job, send), 'skipped');
  subscribed = true;
  record.referenceUrl = 'https://external.example.org/';
  assert.equal(await deliver(db, job, send), 'skipped');
  assert.equal(sent, 1);
});

test('email confirmation links are single use and never start a subscription before confirmation', async () => {
  const tx = { alertConfirmation: { findFirst: async () => null } };
  const ctrl = new AlertsController({ $transaction: (fn) => fn(tx) }, limiter);
  await assert.rejects(ctrl.confirm({ token: 'a'.repeat(43) }, 'test'), { status: 400 });
});
