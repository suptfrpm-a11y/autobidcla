import dns from 'dns';

/**
 * Email policy: block temporary / disposable / throw-away mailbox providers.
 * Real mail providers (Gmail, Outlook, Yahoo, iCloud, Proton, ...) and business / company domains are allowed.
 *
 * Extra domains can be added on Render without code changes:
 *   BLOCKED_EMAIL_DOMAINS=baddomain.com,another.net
 * Domains that must always be allowed (false positives):
 *   ALLOWED_EMAIL_DOMAINS=mycompany.com
 */

const BUILTIN_DISPOSABLE_DOMAINS = [
  // seen on this platform
  'meetincome.com', 'epaiy.com',
  // well-known disposable providers
  'mailinator.com', 'mailinator.net', 'mailinator2.com', 'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org',
  'guerrillamail.biz', 'guerrillamail.de', 'guerrillamailblock.com', 'grr.la', 'sharklasers.com', 'spam4.me',
  '10minutemail.com', '10minutemail.net', '10minutemail.org', '10minutemail.co.uk', '10minemail.com', '10mail.org',
  '20minutemail.com', '30minutemail.com', '60minutemail.com', 'tempmail.com', 'temp-mail.org', 'temp-mail.io',
  'temp-mail.ru', 'tempmail.net', 'tempmail.dev', 'tempmail.email', 'tempmailo.com', 'tempmail.plus',
  'tempmailaddress.com', 'tempinbox.com', 'tempail.com', 'temporary-mail.net', 'tempr.email', 'tmpmail.net',
  'tmpmail.org', 'tmail.ws', 'tmailinator.com', 'throwawaymail.com', 'throwaway.email', 'trashmail.com',
  'trashmail.net', 'trashmail.de', 'trashmail.io', 'trashmail.me', 'trash-mail.com', 'trash-mail.de',
  'yopmail.com', 'yopmail.net', 'yopmail.fr', 'cool.fr.nf', 'jetable.fr.nf', 'nospam.ze.tc', 'nomail.xl.cx',
  'mega.zik.dj', 'speed.1s.fr', 'courriel.fr.nf', 'moncourrier.fr.nf', 'monemail.fr.nf', 'monmail.fr.nf',
  'getnada.com', 'nada.email', 'nada.ltd', 'abyssmail.com', 'boximail.com', 'clrmail.com', 'dropjar.com',
  'getairmail.com', 'inboxbear.com', 'robot-mail.com', 'tafmail.com', 'vomoto.com', 'wuzup.net',
  'dispostable.com', 'discard.email', 'discardmail.com', 'discardmail.de', 'fakeinbox.com', 'fakemail.net',
  'fakemailgenerator.com', 'maildrop.cc', 'mailnesia.com', 'mailcatch.com', 'mailnull.com', 'mailsac.com',
  'mailtemp.info', 'mailtothis.com', 'mintemail.com', 'mohmal.com', 'mytemp.email', 'mytrashmail.com',
  'mt2015.com', 'mt2014.com', 'no-spam.ws', 'objectmail.com', 'oneoffemail.com', 'onewaymail.com',
  'owlymail.com', 'pjjkp.com', 'plexolan.de', 'proxymail.eu', 'putthisinyourspamdatabase.com', 'quickinbox.com',
  'rcpt.at', 'receiveee.com', 'rtrtr.com', 's0ny.net', 'safetymail.info', 'sendspamhere.com', 'sharedmailbox.org',
  'shitmail.me', 'sogetthis.com', 'soodonims.com', 'spam.la', 'spamavert.com', 'spambog.com', 'spambog.de',
  'spambog.ru', 'spambox.us', 'spamcero.com', 'spamex.com', 'spamfree24.com', 'spamfree24.de', 'spamfree24.org',
  'spamgourmet.com', 'spamherelots.com', 'spamhereplease.com', 'spamhole.com', 'spamify.com', 'spaminator.de',
  'spamkill.info', 'spaml.com', 'spaml.de', 'spammotel.com', 'spamobox.com', 'spamoff.de', 'spamslicer.com',
  'spamspot.com', 'spamthis.co.uk', 'spamtrail.com', 'superrito.com', 'suremail.info', 'teleworm.us',
  'armyspy.com', 'cuvox.de', 'dayrep.com', 'einrot.com', 'fleckens.hu', 'gustr.com', 'jourrapide.com',
  'rhyta.com', 'teleworm.com', 'thetempmail.com', 'thankyou2010.com', 'trbvm.com',
  'wegwerfmail.de', 'wegwerfmail.net', 'wegwerfmail.org', 'wegwerfadresse.de', 'wh4f.org', 'willhackforfood.biz',
  'yepmail.net', 'yuurok.com', 'zehnminutenmail.de', 'zetmail.com', 'zippymail.info', 'zoemail.org',
  'emailondeck.com', 'emailfake.com', 'email-fake.com', 'fakemailbox.com', 'fake-box.com', 'fakeemail.club',
  'crazymailing.com', 'burnermail.io', 'ephemail.net', 'etranquil.com', 'getmailet.com',
  'harakirimail.com', 'hulapla.de', 'incognitomail.com', 'incognitomail.net', 'incognitomail.org',
  'inboxalias.com', 'inboxkitten.com', 'instant-mail.de', 'itmtx.com', 'jnxjn.com', 'kasmail.com',
  'klzlk.com', 'lroid.com', 'luxusmail.org', 'mail-temporaire.fr', 'mailbox92.biz', 'mailde.de',
  'maileater.com', 'mailexpire.com', 'mailforspam.com', 'mailfreeonline.com', 'mailguard.me',
  'mailimate.com', 'mailin8r.com', 'mailismagic.com', 'mailme.lv', 'mailmetrash.com', 'mailmoat.com',
  'mailnator.com', 'mailseal.de', 'mailsiphon.com', 'mailslite.com', 'mailtrash.net',
  'mailzilla.com', 'makemetheking.com', 'meltmail.com', 'messagebeamer.de', 'mierdamail.com', 'moakt.com',
  'moakt.cc', 'moakt.ws', 'nepwk.com', 'netmails.com', 'netmails.net', 'neverbox.com', 'nwytg.net',
  'pookmail.com', 'privatdemail.net', 'pubmail.io', 'quickmail.nl',
  'rmqkr.net', 'rppkn.com', 'selfdestructingmail.com', 'smashmail.de', 'snakemail.com', 'sneakemail.com',
  'sofort-mail.de', 'tagyourself.com', 'tempemail.co.za', 'tempemail.com', 'tempemail.net',
  'tempinbox.co.uk', 'tempomail.fr', 'temporaryemail.net', 'temporaryforwarding.com', 'temporaryinbox.com',
  'thisisnotmyrealemail.com', 'tradermail.info', 'trash2009.com', 'trashymail.com', 'trashymail.net',
  'turual.com', 'twinmail.de', 'uggsrock.com', 'upliftnow.com', 'veryrealemail.com', 'vidchart.com',
  'viralplays.com', 'webemail.me', 'xagloo.com', 'xemaps.com', 'xents.com', 'xmaily.com', 'xoxy.net',
  'yanet.me', 'yogamaven.com', 'zxcv.com', 'inboxes.com', 'tempsky.com',
  'mailpoof.com', 'emlhub.com', 'emltmp.com', 'dropmail.me', 'minuteinbox.com', 'luckymail.org', 'tmpeml.com',
  'tmpbox.net', 'mail7.io', 'gmailnator.com', 'emailnator.com', 'fexbox.org',
  'fexpost.com', 'fextemp.com', 'bareed.ws', 'ezztt.com', 'linshiyouxiang.net', 'mailpick.biz', 'tigermail.org',
  'vpn.cx', 'nowmymail.com', 'cmail.club', 'bltiwd.com',
  'jsncos.com', 'dcctb.com', 'ptct.net', 'lnvoke.com', 'vwhins.com',
];

// Unambiguous fragments that only throw-away providers use in their domain names.
const DISPOSABLE_FRAGMENTS = [
  'mailinator', 'guerrillamail', 'tempmail', 'temp-mail', 'tmpmail', '10minutemail', 'yopmail', 'trashmail',
  'throwaway', 'sharklasers', 'getnada', 'dispostable', 'fakeinbox', 'fakemail', 'spambog', 'maildrop',
  'mailnesia', 'mohmal', 'emailondeck', 'temporary-mail', 'tempinbox', 'burnermail', 'discardmail',
];

function parseEnvList(name: string): Set<string> {
  return new Set(
    String(process.env[name] || '')
      .split(/[\s,;]+/)
      .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
      .filter(Boolean)
  );
}

const builtin = new Set(BUILTIN_DISPOSABLE_DOMAINS.map((d) => d.toLowerCase()));

export function getEmailDomain(email: string): string {
  const e = String(email || '').trim().toLowerCase();
  const at = e.lastIndexOf('@');
  return at >= 0 ? e.slice(at + 1) : '';
}

function domainMatches(domain: string, set: Set<string>): boolean {
  if (set.has(domain)) return true;
  // also match sub-domains of a listed domain (a.b.mailinator.com)
  const parts = domain.split('.');
  for (let i = 1; i < parts.length - 1; i++) {
    if (set.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

export function isDisposableEmail(email: string): boolean {
  const domain = getEmailDomain(email);
  if (!domain || !domain.includes('.')) return false;
  if (domainMatches(domain, parseEnvList('ALLOWED_EMAIL_DOMAINS'))) return false;
  if (domainMatches(domain, builtin)) return true;
  if (domainMatches(domain, parseEnvList('BLOCKED_EMAIL_DOMAINS'))) return true;
  return DISPOSABLE_FRAGMENTS.some((f) => domain.includes(f));
}

/** True when this server's DNS resolver works (a known-good domain resolves). Guards against false "invalid domain" results. */
async function dnsResolverWorks(): Promise<boolean> {
  try {
    const mx = await Promise.race([
      dns.promises.resolveMx('gmail.com'),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('dns-timeout')), 2500)),
    ]);
    return Array.isArray(mx) && mx.length > 0;
  } catch {
    return false;
  }
}

/** True if the domain can receive mail (has MX or at least an A record). Fails open on DNS errors/timeouts. */
export async function domainCanReceiveMail(domain: string): Promise<boolean> {
  if (!domain || !domain.includes('.')) return false;
  const verdict = await domainCanReceiveMailRaw(domain);
  if (verdict) return true;
  // Only say "cannot receive mail" if our own DNS is clearly working; otherwise do not block real users.
  return !(await dnsResolverWorks());
}

async function domainCanReceiveMailRaw(domain: string): Promise<boolean> {
  const withTimeout = <T,>(p: Promise<T>, ms: number) =>
    Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('dns-timeout')), ms))]);
  try {
    const mx = await withTimeout(dns.promises.resolveMx(domain), 2500);
    if (Array.isArray(mx) && mx.length > 0) return true;
  } catch (err: any) {
    if (err?.code === 'ENOTFOUND' || err?.code === 'ENODATA') {
      try {
        const a = await withTimeout(dns.promises.resolve4(domain), 2000);
        return Array.isArray(a) && a.length > 0;
      } catch (err2: any) {
        if (err2?.code === 'ENOTFOUND' || err2?.code === 'ENODATA') return false;
        return true;
      }
    }
    return true; // timeout / network problem: do not block real users
  }
  return false;
}

export const DISPOSABLE_EMAIL_MESSAGE =
  'Temporary or disposable email addresses are not allowed. Please use a personal email (Gmail, Outlook, Yahoo, iCloud) or your business email.';
