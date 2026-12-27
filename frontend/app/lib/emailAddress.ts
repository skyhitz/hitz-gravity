// What counts as an email address here, for the app and the Worker alike.
//
// An address is an account: its key derives from the address, and sign-in
// links, claims and transfers go to it. So the form is strict, one plain
// mailbox as people type it. Display names, comments, quotes, angle brackets
// and letters outside ASCII are refused: a mail program could deliver such an
// address to a mailbox other than the one this code thinks it is.
//
// Every address the reparation campaign mailed has this form.

const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** The longest address mail can be sent to (RFC 5321). */
const MAX_LENGTH = 254;

export function isValidEmail(raw: string): boolean {
  const address = raw.trim().toLowerCase();
  return address.length <= MAX_LENGTH && ADDRESS.test(address);
}
