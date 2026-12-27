-- Sign-in and claims: what may happen only once is decided here, in one
-- database that answers for every request, not in KV, whose reads can be a
-- minute old and which has no "only if nobody did it before".

-- Every leg of a legacy claim that was paid or is being paid
-- (functions/_lib/claim-ledger.ts). A leg is a payment of HITZ or of XLM to
-- the account an email derives. The row outlives the claim's own record in
-- KV: once a leg is here as paid, it is never paid again, whatever that
-- record says or whether it still exists.
CREATE TABLE claim_payouts (
  address     TEXT NOT NULL,               -- the email's account (G...)
  leg         TEXT NOT NULL CHECK (leg IN ('hitz', 'xlm')),
  amount      TEXT NOT NULL,               -- display units
  status      TEXT NOT NULL CHECK (status IN ('open', 'paid')),
  tx_hash     TEXT,                        -- written before the transaction is sent
  expires_at  INTEGER,                     -- unix seconds: it can't land after this
  lease       TEXT,                        -- the request paying it now
  lease_until INTEGER NOT NULL DEFAULT 0,  -- unix seconds
  updated_at  TEXT NOT NULL,               -- ISO 8601
  PRIMARY KEY (address, leg)
);

-- Claims the operator has checked and released. A claim pays itself only at
-- the mail providers in functions/_lib/claim-providers.ts; any other waits
-- for a row here. Nothing public writes to it: a row is inserted with
-- `wrangler d1 execute` (frontend/README.md, "Claims that wait for a check").
CREATE TABLE claim_releases (
  address    TEXT PRIMARY KEY,             -- the email's account (G...)
  note       TEXT,                         -- who it is and how it was checked
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Ids that are no longer good: sign-in tokens that were used and sessions
-- that were signed out (functions/_lib/spent.ts). Pruned by the cron once
-- the thing itself would have expired.
CREATE TABLE spent (
  id         TEXT PRIMARY KEY,             -- "signin:<sha256 of the token>" | "session:<id>"
  expires_at INTEGER NOT NULL              -- unix seconds
);

-- The claims paid before this ledger existed, read from the chain, so that
-- none of them can be queued and paid again.
--
-- HITZ legs since 11 May 2026 are in hitz_events: the sponsor
-- (GBER7ROB...NJNB) transfers HITZ for claims and for nothing else. The
-- events go back no further, and XLM payments are not in them, so those legs
-- are listed.
INSERT INTO claim_payouts (address, leg, amount, status, tx_hash, updated_at) VALUES
  ('GCHHSCTL7BXMHC2PPI7B2PF7SZHBOG5ICZXFIKWS75MVDMAZOIHL54ES', 'hitz', '52.1770890', 'paid', '75cd3158705cec7c4a56d6d9c1e4f04f3141ab6716004b1bc9da673839fda400', '2026-04-28T01:46:35Z'),
  ('GAK5IIT3MNPKP2X4X5LAPBXCVZUOJUVEC4BAE7BYYD3O6B56IMDY3HY3', 'hitz', '52.1770890', 'paid', '09179cc30684a2a22b0b08850a3e6ef405415cef010875c7263e452d22772f18', '2026-04-28T02:04:04Z'),
  ('GCKMDOWTC6AG3EIZDXX3YXGXFPSVTTK3SIH3TFXRG4JJBJBAGH6LHMBO', 'hitz', '156.3225588', 'paid', '0c762951047db41024cc4ad712a05becb71d07a2fa9c164c7b5324f7f18ddb65', '2026-04-28T02:09:46Z'),
  ('GCKMDOWTC6AG3EIZDXX3YXGXFPSVTTK3SIH3TFXRG4JJBJBAGH6LHMBO', 'xlm', '110.0571429', 'paid', '68a761939fb27c671b8be130291ccd1c907b38a514ec58a1b74c327e4e766850', '2026-04-28T02:09:52Z'),
  ('GCJFOFPBLEQBTH32SNE5IIZSVPTP65Q3OD4EH3YXYIRO5UXGUZ2CR5WJ', 'hitz', '52.1770890', 'paid', '1ed1a23c94d3f760c8492de807e3efdcdb64103762123f5583be39420cea0950', '2026-04-28T02:24:25Z'),
  ('GC6VMPDK667P4KHKVFYNFLUZH66VCXIXQU32RGYBKDYQNFNDSR3KRG7G', 'hitz', '52.1770890', 'paid', '23188fa3e5cf3a2bd644f4a9f5732bbbf17e23917209b4613ed9ac00c7a0804f', '2026-04-28T04:56:14Z'),
  ('GBV7ND4ZTCDJ2UY647A6XSOKPJPGPYMJJKERFNVATHAFJPFJC3RS2I35', 'hitz', '47.8985677', 'paid', 'afcdd67e5eefe3492f32fd16b1d6e12ceb495b124185c2674b10e11daedc0119', '2026-04-28T08:38:36Z'),
  ('GBV7ND4ZTCDJ2UY647A6XSOKPJPGPYMJJKERFNVATHAFJPFJC3RS2I35', 'xlm', '33.7224490', 'paid', 'b96a7d42b58e14857de829a688efaf13b5b30ed77407765609179cf6e182b403', '2026-04-28T08:38:42Z'),
  ('GBNM2D224XV4PHAOOVXICDTKYF7OGRK42GZIWQE7CPL3FRT66OFLJWX2', 'hitz', '52.1770890', 'paid', '9b6395f3c72b45fe92b8299badef40facbfe5fb8f479ce4c4a90d0fd260afe32', '2026-04-28T09:06:23Z'),
  ('GDC7EHVHC7AVACNN3A2HMHJV5YKKRQRE4H5YT5ESEKELLY33JPWSEQDN', 'hitz', '52.1770890', 'paid', '31a8f3b88530e051863e731b4033144fb83f18e28c08cc75a882cb2835adbcaf', '2026-04-29T20:54:35Z'),
  ('GDMAYOC4PIHJ35K33CEMU2KGLTSU65JRVOALREWRRLHLTHMQKIBOPJCB', 'hitz', '49.0986408', 'paid', 'e32aa9422b37ca54b778f8396eb3452c313affb777aad84dd09e89256a140402', '2026-05-05T23:17:39Z'),
  ('GDMAYOC4PIHJ35K33CEMU2KGLTSU65JRVOALREWRRLHLTHMQKIBOPJCB', 'xlm', '34.5673469', 'paid', '73c8cbca9292a5b97c3d3e105b77897f008d488b9a64e8d6f8af657af6c8731c', '2026-05-05T23:17:45Z'),
  ('GB7VFNCI7AQJ4U6BENGXMZIXUZUSFR5LNNCVQCUPIUG6ZAQZJGWKWFKY', 'hitz', '1000.0000000', 'paid', '6e85acbf0ce3ac61e9bf491ef1f9b60796b49ae4dbcaac5893bc1ffe060b6d68', '2026-05-06T08:40:27Z'),
  ('GB7VFNCI7AQJ4U6BENGXMZIXUZUSFR5LNNCVQCUPIUG6ZAQZJGWKWFKY', 'xlm', '704.0387755', 'paid', '20dce728244de23251c6d02a4ca972bb7900fd5cea7df766bc125af749356699', '2026-05-06T08:40:38Z'),
  ('GDRU6UFZ4JQJMTLDL4NAD7WTKMCT3ZQZIWHOOTH4QGGWURC2EBHMAIYY', 'xlm', '19.8367347', 'paid', '6a045fe3b78ae8ace3c928468d6546a01f3e8908231dac676af844aedc6dde4b', '2026-05-13T18:32:51Z'),
  ('GAK4FPJQCOR7U2YZH6GDZ67WUTADZ6MV23GLMGYHXQA7YTPWMONJSVF6', 'xlm', '206.9081633', 'paid', '8a8c58d807754475d98f7dc128b4ad40e3241652351bd3ced050ff6810c08676', '2026-07-05T21:11:38Z');

INSERT OR IGNORE INTO claim_payouts (address, leg, amount, status, tx_hash, updated_at)
SELECT json_extract(topics, '$[1]'), 'hitz', printf('%.7f', CAST(json_extract(data, '$') AS INTEGER) / 1e7), 'paid', tx_hash, ts
FROM hitz_events
WHERE name = 'transfer'
  AND json_extract(topics, '$[0]') = 'GBER7ROBYH5NFFKXCDGTSMUKTDQ4U3MEUTUCPJRZZY6EYZVEFDBVNJNB';
