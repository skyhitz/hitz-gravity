// Which legacy claims pay themselves.
//
// A claim is paid to whoever can open the mailbox it was sent to. That proves
// who they are only where a mailbox is private and stays with its owner, which
// can be said of the large mail providers below. Anywhere else it may prove
// nothing: anyone can read a public inbox, register a company's domain after
// it lapsed, or own the misspelling of a provider's name. So a claim at any
// other domain waits until the operator has checked it and released it
// (`claim_releases`, claim-ledger.ts). It isn't lost, and signing in works the
// same for everyone.
//
// The list names who is trusted rather than who isn't: new public inboxes open
// every day, and a list of those would always be behind.
//
// Every name was checked against its mail servers (MX records, 27 Dec 2026).
// Check one before adding it. The name alone says little: outlook.co.uk,
// outlook.ch and yahoo.hr, for example, are not run by Microsoft or Yahoo.

const PROVIDERS = `
  Microsoft:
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
  Yahoo:
    yahoo.com yahoo.at yahoo.be yahoo.bg yahoo.ca yahoo.cl yahoo.co.id yahoo.co.il yahoo.co.in yahoo.co.jp
    yahoo.co.kr yahoo.co.nz yahoo.co.th yahoo.co.uk yahoo.co.za yahoo.com.ar yahoo.com.au yahoo.com.br
    yahoo.com.co yahoo.com.hk yahoo.com.mx yahoo.com.my yahoo.com.pe yahoo.com.ph yahoo.com.sg yahoo.com.tr
    yahoo.com.tw yahoo.com.ve yahoo.com.vn yahoo.cz yahoo.de yahoo.dk yahoo.es yahoo.fi yahoo.fr yahoo.gr
    yahoo.hu yahoo.ie yahoo.in yahoo.it yahoo.lt yahoo.lv yahoo.nl yahoo.no yahoo.pl yahoo.pt yahoo.ro
    yahoo.rs yahoo.se yahoo.sk ymail.com rocketmail.com myyahoo.com
  Google:
    gmail.com googlemail.com
  Apple:
    icloud.com me.com mac.com
  AOL:
    aol.com aim.com verizon.net
  Privacy-minded and paid mail:
    proton.me protonmail.com protonmail.ch pm.me tuta.com tuta.io tutanota.com tutanota.de tutamail.com
    fastmail.com fastmail.fm hey.com zoho.com zohomail.com posteo.de mailbox.org
  GMX, mail.com and web.de:
    mail.com gmx.com gmx.net gmx.de gmx.at gmx.ch gmx.us gmx.fr gmx.es gmx.co.uk web.de
  Germany, France, Italy, the Low Countries, Switzerland:
    t-online.de freenet.de orange.fr wanadoo.fr free.fr laposte.net sfr.fr neuf.fr bbox.fr numericable.fr
    libero.it virgilio.it tiscali.it alice.it tim.it tin.it telenet.be skynet.be ziggo.nl home.nl kpnmail.nl
    planet.nl hetnet.nl xs4all.nl bluewin.ch
  United States and Canada:
    comcast.net att.net sbcglobal.net bellsouth.net pacbell.net cox.net charter.net spectrum.net
    roadrunner.com rr.com optonline.net optimum.net earthlink.net shaw.ca rogers.com bell.net sympatico.ca
    telus.net videotron.ca
  United Kingdom, Australia, New Zealand:
    btinternet.com sky.com virginmedia.com ntlworld.com blueyonder.co.uk talktalk.net bigpond.com
    bigpond.net.au optusnet.com.au iinet.net.au xtra.co.nz
  Brazil, Asia:
    uol.com.br bol.com.br terra.com.br globo.com ig.com.br qq.com foxmail.com 163.com 126.com yeah.net
    sina.com sina.cn sohu.com aliyun.com naver.com daum.net hanmail.net nate.com rediffmail.com
  Central and Eastern Europe:
    seznam.cz email.cz centrum.cz wp.pl o2.pl onet.pl op.pl interia.pl abv.bg ukr.net i.ua yandex.ru
    yandex.com yandex.by yandex.kz ya.ru mail.ru bk.ru list.ru inbox.ru internet.ru rambler.ru
`;

const TRUSTED = new Set(PROVIDERS.split("\n").flatMap((line) => (line.endsWith(":") ? [] : line.split(" "))).filter(Boolean));

/** Whether a claim at this address (normalized) pays itself. */
export function paysItself(email: string): boolean {
  return TRUSTED.has(email.slice(email.lastIndexOf("@") + 1));
}
