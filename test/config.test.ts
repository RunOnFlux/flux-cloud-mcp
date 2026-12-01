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
