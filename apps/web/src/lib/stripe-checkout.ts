/**
 * Stripe's embedded checkout, for a ticket order. Stripe only allows its script from its own host,
 * so it is loaded here, when someone is about to pay, and on no other page or step. The address is the
 * one Sane loads: the version has to match the checkouts its server makes.
 */
const SCRIPT = 'https://js.stripe.com/endive/stripe.js';

interface Embedded {
  mount(el: HTMLElement): void;
  destroy(): void;
}
type StripeJs = (publicKey: string, options: { stripeAccount: string }) => { createEmbeddedCheckoutPage(o: { fetchClientSecret: () => Promise<string> }): Promise<Embedded> };

const loaded = () => (window as unknown as { Stripe?: StripeJs }).Stripe;
let loading: Promise<StripeJs> | undefined;

function loadStripe(): Promise<StripeJs> {
  loading ??= new Promise<StripeJs>((resolve, reject) => {
    const settle = () => (loaded() ? resolve(loaded()!) : reject(new Error('Stripe.js did not load')));
    if (loaded()) return settle();
    const script = Object.assign(document.createElement('script'), { src: SCRIPT, async: true });
    script.addEventListener('load', settle);
    script.addEventListener('error', settle);
    document.head.append(script);
  }).catch((cause: unknown) => {
    loading = undefined; // "Try again" loads it afresh.
    throw cause;
  });
  return loading;
}

/** Shows the payment form in `el`, on the seller's own Stripe account. Answers how to take it down. */
export async function mountCheckout(el: HTMLElement, provider: { publicKey: string; accountId: string }, clientSecret: string): Promise<() => void> {
  const Stripe = await loadStripe();
  const checkout = await Stripe(provider.publicKey, { stripeAccount: provider.accountId }).createEmbeddedCheckoutPage({ fetchClientSecret: async () => clientSecret });
  checkout.mount(el);
  return () => checkout.destroy();
}
