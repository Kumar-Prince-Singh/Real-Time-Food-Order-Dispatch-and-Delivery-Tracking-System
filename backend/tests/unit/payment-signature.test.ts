import crypto from 'crypto';
import { env } from '../../src/config/env';
import { paymentService } from '../../src/services/payment.service';
import { UnauthorizedError } from '../../src/utils/errors';

describe('Payment Webhook Signature Verification', () => {
  const payload = JSON.stringify({
    id: 'evt-test-1',
    type: 'payment.succeeded',
    data: { order_id: 'order-1', amount: 50000 },
  });
  const rawBody = Buffer.from(payload, 'utf8');

  function makeSig(timestampSec: number, body: Buffer, secret = env.WEBHOOK_SECRET): string {
    const hmac = crypto
      .createHmac('sha256', secret)
      .update(`${timestampSec}.${body.toString('utf8')}`)
      .digest('hex');
    return `t=${timestampSec},v1=${hmac}`;
  }

  it('accepts a valid recent signature', () => {
    const sig = makeSig(Math.floor(Date.now() / 1000), rawBody);
    expect(() => paymentService.verifySignature(sig, rawBody)).not.toThrow();
  });

  it('rejects missing signature header', () => {
    expect(() => paymentService.verifySignature(undefined, rawBody)).toThrow(UnauthorizedError);
  });

  it('rejects invalid HMAC signature', () => {
    const t = Math.floor(Date.now() / 1000);
    const forged = makeSig(t, rawBody, 'wrong_secret');
    expect(() => paymentService.verifySignature(forged, rawBody)).toThrow(UnauthorizedError);
  });

  it('rejects tampered payload body', () => {
    const sig = makeSig(Math.floor(Date.now() / 1000), rawBody);
    const tampered = Buffer.from(payload.replace('50000', '100'), 'utf8');
    expect(() => paymentService.verifySignature(sig, tampered)).toThrow(UnauthorizedError);
  });

  it('rejects stale/replayed timestamps beyond tolerance', () => {
    const staleTs = Math.floor(Date.now() / 1000) - 600;
    const sig = makeSig(staleTs, rawBody);
    expect(() => paymentService.verifySignature(sig, rawBody)).toThrow(UnauthorizedError);
  });
});
