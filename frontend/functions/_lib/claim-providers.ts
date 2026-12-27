// Which legacy claims pay themselves.
//
// A claim is paid to whoever can open the mailbox it was sent to. That proves
// who they are only where a mailbox is private and never becomes somebody
// else's. Anyone can read a public inbox, register a company's domain after it
// lapsed, or own the misspelling of a provider's name, and some providers give
// an address that was deleted, or unused for a year, to the next person who
// asks (GMX, mail.com, web.de and mailbox.org say so). So a claim pays itself
// only at the providers below. At any other domain it waits until the operator
// has checked it and released it (`claim_releases`, claim-ledger.ts). It isn't
// lost, and signing in works the same for everyone.
//
// The list names who is trusted rather than who isn't: new public inboxes open
// every day, and a list of those would always be behind.
//
// Before adding a provider, find where it says what becomes of a deleted
// address, and look up who runs the mail servers of each domain (MX records).
// The name alone says little: outlook.co.uk and yahoo.hr are not run by
// Microsoft or Yahoo, and yahoo.co.jp is another company's. All of these were
// checked on 27 Dec 2026. Apple's word is the weakest: it blocks a deleted
// address for years, but doesn't say forever.

const PROVIDERS = `
  Google, "can't be used by anyone in the future", support.google.com/mail/answer/61177:
    gmail.com googlemail.com
  Microsoft, "can't be associated with any Microsoft account again", support.microsoft.com/es-es/outlook/add-or-remove-an-email-alias-in-outlook-com (in Spanish; the English page is gone):
    hotmail.com hotmail.at hotmail.be hotmail.ca hotmail.ch hotmail.cl hotmail.co.id hotmail.co.il
    hotmail.co.jp hotmail.co.nz hotmail.co.th hotmail.co.uk hotmail.co.za hotmail.com.ar hotmail.com.au
    hotmail.com.br hotmail.com.hk hotmail.com.my hotmail.com.tr hotmail.com.tw hotmail.com.vn hotmail.cz
    hotmail.de hotmail.dk hotmail.es hotmail.fi hotmail.fr hotmail.gr hotmail.hu hotmail.ie hotmail.it
    hotmail.lt hotmail.lv hotmail.nl hotmail.no hotmail.pt hotmail.rs hotmail.se hotmail.sk live.com live.at
    live.be live.ca live.ch live.cl live.co.in live.co.uk live.co.za live.com.ar live.com.au live.com.mx
    live.com.my live.de live.dk live.fi live.fr live.ie live.in live.it live.jp live.nl live.no live.ph
    live.ru live.se outlook.com outlook.at outlook.be outlook.cl outlook.co.id outlook.co.il outlook.co.nz
    outlook.co.th outlook.com.ar outlook.com.au outlook.com.br outlook.com.tr outlook.com.vn outlook.cz
    outlook.de outlook.dk outlook.es outlook.fr outlook.hu outlook.ie outlook.in outlook.it outlook.jp
    outlook.kr outlook.lv outlook.my outlook.ph outlook.pt outlook.sg outlook.sk msn.com windowslive.com
    passport.com
  Yahoo, "We don't make deleted Yahoo IDs available to anyone else", help.yahoo.com/kb/SLN3060.html:
    yahoo.com yahoo.at yahoo.be yahoo.bg yahoo.ca yahoo.cl yahoo.co.id yahoo.co.il yahoo.co.in yahoo.co.kr
    yahoo.co.nz yahoo.co.th yahoo.co.uk yahoo.co.za yahoo.com.ar yahoo.com.au yahoo.com.br yahoo.com.co
    yahoo.com.hk yahoo.com.mx yahoo.com.my yahoo.com.pe yahoo.com.ph yahoo.com.sg yahoo.com.tr yahoo.com.tw
    yahoo.com.ve yahoo.com.vn yahoo.cz yahoo.de yahoo.dk yahoo.es yahoo.fi yahoo.fr yahoo.gr yahoo.hu yahoo.ie
    yahoo.in yahoo.it yahoo.lt yahoo.lv yahoo.nl yahoo.no yahoo.pl yahoo.pt yahoo.ro yahoo.rs yahoo.se
    yahoo.sk ymail.com rocketmail.com myyahoo.com
  AOL, run by Yahoo, "You can't use it again, and neither can anyone else", help.aol.com/articles/close-your-account:
    aol.com aim.com verizon.net
  Apple, no new Apple Account with the address "for several years", support.apple.com/102559:
    icloud.com me.com mac.com
  Proton, "generally can't be recovered or assigned to a new account", proton.me/support/inactive-accounts:
    proton.me protonmail.com protonmail.ch pm.me
  Tuta, "We do not recycle Tuta addresses", tuta.com/support:
    tuta.com tuta.io tutanota.com tutanota.de tutamail.com
`;

const TRUSTED = new Set(PROVIDERS.split("\n").flatMap((line) => (line.endsWith(":") ? [] : line.split(" "))).filter(Boolean));

/** Whether a claim at this address (normalized) pays itself. */
export function paysItself(email: string): boolean {
  return TRUSTED.has(email.slice(email.lastIndexOf("@") + 1));
}
