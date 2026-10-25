import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPayment,
  estimateSize,
  selectInputs,
  selectSpendable,
  DUST_LIMIT,
} from '../src/chain.js';
import utxolib from '@runonflux/utxo-lib';
import { Chain } from '@runonflux/flux-spec';
import { generateIdentity } from '../src/keys.js';

const utxo = (satoshis: number, confirmations = 10, coinbase = false) => ({
  txid: 'a'.repeat(64),
  vout: 0,
  satoshis,
  confirmations,
  coinbase,
});

test('immature coinbase and unconfirmed outputs are not spendable', () => {
  const spendable = selectSpendable([
    utxo(1e8, 0),
    utxo(1e8, 50, true),
    utxo(1e8, 150, true),
    utxo(1e8, 1),
  ]);
  assert.equal(spendable.length, 2);
});

test('input selection covers amount plus an honest fee', () => {
  const selection = selectInputs([utxo(5e8), utxo(1e8)], 2e8, 64);
  assert.equal(selection.inputs.length, 1);
  assert.equal(selection.fee, estimateSize(1, 2, 64));
  assert.equal(selection.change, 5e8 - 2e8 - selection.fee);
  assert.throws(() => selectInputs([utxo(1e8)], 2e8, 64), /Insufficient funds/);
});

test('a payment pays the network address, then change, with the hash last', () => {
  const payer = generateIdentity();
  const hash = 'f'.repeat(64);
  const payment = buildPayment({
    wif: payer.wif,
    chain: Chain.MAIN,
    amountSat: 193200000,
    message: hash,
    utxos: [{ ...utxo(3e8), txid: 'b'.repeat(64) }],
    height: 2925000,
  });
  assert.equal(payment.inputs, 1);
  assert.ok(payment.fee < 1000);
  assert.ok(payment.change > DUST_LIMIT);
  assert.match(payment.txid, /^[0-9a-f]{64}$/);
  const network = utxolib.networks.flux;
  const outs = utxolib.Transaction.fromHex(payment.hex, network).outs;
  assert.equal(outs.length, 3);
  assert.equal(
    utxolib.address.fromOutputScript(outs[0]!.script, network),
    't3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX',
  );
  assert.equal(outs[0]!.value, 193200000);
  assert.equal(utxolib.address.fromOutputScript(outs[1]!.script, network), payer.fluxAddress);
  assert.equal(outs[2]!.value, 0);
  assert.equal(
    Buffer.from(utxolib.script.nullData.output.decode(outs[2]!.script)).toString('utf8'),
    hash,
  );
});

test('a payment refuses a message that is not a message hash', () => {
  assert.throws(
    () =>
      buildPayment({
        wif: generateIdentity().wif,
        chain: Chain.MAIN,
        amountSat: 1e8,
        message: 'x'.repeat(64),
        utxos: [utxo(3e8)],
        height: 2925000,
      }),
    /hash must be 64 lowercase hex characters/,
  );
});
