import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentSession, generateIdentity } from '@runonflux/flux-apps-sdk';
import { loadConfig, ownerSigner, signersFromConfig } from '../src/config.js';

test('one Flux ID key keeps one signer, so its FluxOS session is signed once', async () => {
  const { wif } = generateIdentity();
  assert.equal(ownerSigner(wif), ownerSigner(wif));
  assert.equal(await currentSession(ownerSigner(wif)), await currentSession(ownerSigner(wif)));
});

test('the signers are the configured keys, and a missing key is named', () => {
  const owner = generateIdentity();
  const payer = generateIdentity();
  const signers = signersFromConfig(
    loadConfig({ FLUX_ID_PRIVATE_KEY: owner.wif, FLUX_PAYMENT_PRIVATE_KEY: payer.wif }),
  );
  assert.equal(signers.owner.fluxId, owner.zelid);
  assert.equal(signers.payer.address, payer.fluxAddress);
  assert.throws(
    () => signersFromConfig(loadConfig({ FLUX_ID_PRIVATE_KEY: owner.wif })),
    /FLUX_PAYMENT_PRIVATE_KEY is not configured/,
  );
  assert.throws(() => signersFromConfig(loadConfig({})), /FLUX_ID_PRIVATE_KEY is not configured/);
});

test('the shared app domain is mainnet’s on main, none on labnet, and the setting overrides either', () => {
  assert.equal(loadConfig({}).appDomain, 'app.runonflux.io');
  assert.equal(loadConfig({ FLUX_CHAIN: 'labnet' }).appDomain, undefined);
  assert.equal(
    loadConfig({ FLUX_CHAIN: 'labnet', FLUX_APP_DOMAIN: 'apps.example.test' }).appDomain,
    'apps.example.test',
  );
});

test('the payment signer pays in the configured chain’s address format', () => {
  const owner = generateIdentity();
  const payer = generateIdentity();
  const signers = signersFromConfig(
    loadConfig({
      FLUX_CHAIN: 'labnet',
      FLUX_API_URL: 'http://127.0.0.1:1',
      FLUX_EXPLORER_URLS: 'http://127.0.0.1:1',
      FLUX_ID_PRIVATE_KEY: owner.wif,
      FLUX_PAYMENT_PRIVATE_KEY: payer.wif,
    }),
  );
  assert.equal(signers.owner.fluxId, owner.zelid);
  assert.match(signers.payer.address, /^tm/);
});
