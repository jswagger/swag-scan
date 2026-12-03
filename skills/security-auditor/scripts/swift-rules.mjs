// Swift rules for the Security Auditor (SS-128). They run on changed Swift files, and the ATS rule (SW-603) also runs on
// changed `.plist` files (Info.plist).
//
// Swift has no statement terminator, so the shared statement splitter cannot be used here. This module reads one
// statement at a time instead: from the changed line, across open parentheses and brackets, trailing operators and
// leading `.method` chains, for at most ten lines. Comments are removed and strings are replaced by markers ("S" for a
// plain string, "I" for one with `\(interpolation)`), the same way the other language modules do it.
//
// Every rule is a lead for the model pass, not a verdict. Context-dependent rules carry `confidence: 'lower'`.
// Empty `catch` blocks and hardcoded credentials already fire from the shared rules (CRIT-301, CRIT-201), so they are
// not repeated here.

import { createReporter, LOWER, SUSPICIOUS, clip, linesFor } from './rule-helpers.mjs';

const MAX_STATEMENT_LINES = 10;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;

const SENSITIVE = /(?:password|passwd|passcode|\bpin\b|secret|token|api[_-]?key|apikey|private[_-]?key|credential|authorization|auth[_-]?(?:token|key|secret|code|header)|session[_-]?(?:id|key|token)|refresh|bearer|\bssn\b|access[_-]?key)/i;
const RANDOM_SENSITIVE = /(?:token|nonce|\bkey\b|password|\botp\b|session|salt|\biv\b|secret|csrf|passcode)/i;

/**
 * Reads one Swift statement from the start of `text` (the changed line and the lines after it).
 * `raw` is the statement with comments removed; `masked` also has every string replaced by "S" or "I".
 */
export function readStatement(text) {
  let raw = '';
  let masked = '';
  let depth = 0;
  let lines = 1;
  let index = 0;

  const continues = () => {
    const tail = masked.trimEnd();
    if (depth > 0) return true;
    if (/(?:[,+*/=?:.(\[]|&&|\|\||->)$/.test(tail) && !/\/\/$/.test(tail)) return true;
    const next = /^(?:[ \t]*\r?\n)*[ \t]*(\S[^\n]{0,2})/.exec(text.slice(index + 1));
    return Boolean(next && /^(?:\.[A-Za-z]|\?\.|&&|\|\||\+\s|:\s|\?\s)/.test(next[1]));
  };

  while (index < text.length) {
    const char = text[index];

    if (char === '\n') {
      if (lines >= MAX_STATEMENT_LINES || !continues()) break;
      lines += 1;
      raw += ' ';
      masked += ' ';
      index += 1;
      continue;
    }

    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      const stop = end === -1 ? text.length : end + 2;
      lines += (text.slice(index, stop).match(/\n/g) ?? []).length;
      raw += ' ';
      masked += ' ';
      index = stop;
      continue;
    }

    if (char === '"' || (char === '#' && /^#+"/.test(text.slice(index, index + 4)))) {
      const hashes = char === '#' ? /^#+/.exec(text.slice(index))[0] : '';
      const quoteAt = index + hashes.length;
      const triple = text.startsWith('"""', quoteAt);
      const closing = (triple ? '"""' : '"') + hashes;
      const escape = `\\${hashes}`;
      let cursor = quoteAt + (triple ? 3 : 1);
      let interpolated = false;
      while (cursor < text.length) {
        if (text.startsWith(`${escape}(`, cursor)) {
          interpolated = true;
          let parens = 1;
          cursor += escape.length + 1;
          while (cursor < text.length && parens > 0) {
            if (text[cursor] === '(') parens += 1;
            else if (text[cursor] === ')') parens -= 1;
            cursor += 1;
          }
          continue;
        }
        if (text[cursor] === '\\') { cursor += 2; continue; }
        if (text.startsWith(closing, cursor)) { cursor += closing.length; break; }
        if (text[cursor] === '\n') {
          if (!triple) break;
          lines += 1;
        }
        cursor += 1;
      }
      raw += text.slice(index, cursor);
      masked += interpolated ? '"I"' : '"S"';
      index = cursor;
      continue;
    }

    if (char === '(' || char === '[') depth += 1;
    else if ((char === ')' || char === ']') && depth > 0) depth -= 1;
    raw += char;
    masked += char;
    index += 1;
  }

  return { raw: raw.replace(/\s+/g, ' ').trim(), masked: masked.replace(/\s+/g, ' ').trim(), lines };
}

/** The first line of the statement that holds `lines[index]`: continuation lines are joined back to where they start. */
function statementStart(lines, index) {
  let start = index;
  for (let step = 0; step < MAX_STATEMENT_LINES - 1 && start > 0; step += 1) {
    const previous = (lines[start - 1] ?? '').replace(/\/\/.*$/, '').trimEnd();
    const current = lines[start] ?? '';
    const hangs = /(?:[,+=?:.(\[]|&&|\|\||->)$/.test(previous) && previous.trim() !== '';
    const chained = /^\s*(?:\.[A-Za-z]|\?\.|&&|\|\|)/.test(current);
    if (hangs || chained) start -= 1;
    else break;
  }
  return start;
}

const interpolationsOf = (raw) => [...raw.matchAll(/\\\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)].map((match) => match[1]);

/** True when a sensitive name appears in the code of a statement (not inside a plain string) or inside `\( )`. */
const holdsSensitiveValue = (statement, pattern = SENSITIVE) =>
  pattern.test(statement.masked) || interpolationsOf(statement.raw).some((part) => pattern.test(part));

const USER_DEFAULTS_WRITE = /\b(?:UserDefaults\s*\.\s*standard|[A-Za-z_]*[dD]efaults|[A-Za-z_]*[sS]ettings)\s*\.\s*(?:set|setValue|setObject)\s*\(/;
const APP_STORAGE = /@AppStorage\s*\(\s*"([^"]+)"/;
const KEYCHAIN_ALWAYS = /\bkSecAttrAccessibleAlways(?:ThisDeviceOnly)?\b/;
const FILE_PROTECTION_NONE = /\bNSFileProtectionNone\b|\bFileProtectionType\s*\.\s*none\b|\.noFileProtection\b/;
const PLAIN_FILE_WRITE = /\.write\s*\(\s*(?:to|toFile)\s*:|\bcreateFile\s*\(\s*atPath\s*:/;

const TRUST_CREDENTIAL = /\bURLCredential\s*\(\s*trust\s*:/;
const USE_CREDENTIAL = /\.useCredential\b|NSURLSessionAuthChallengeUseCredential/;
const TRUST_EVALUATION = /\b(?:SecTrustEvaluateWithError|SecTrustEvaluate|SecTrustSetAnchorCertificates|SecTrustSetPolicies|ServerTrustManager|evaluate\s*\(\s*(?:serverTrust|trust))\b/;
const DISABLED_TRUST = /\bDisabledTrustEvaluator\s*\(/;

const ATS_BROAD = /<key>\s*(NSAllowsArbitraryLoads|NSAllowsArbitraryLoadsInWebContent|NSAllowsArbitraryLoadsForMedia)\s*<\/key>/;
const ATS_DOMAIN_HTTP = /<key>\s*(NSExceptionAllowsInsecureHTTPLoads|NSThirdPartyExceptionAllowsInsecureHTTPLoads)\s*<\/key>/;
const ATS_MIN_TLS = /<key>\s*(?:NSExceptionMinimumTLSVersion|NSThirdPartyExceptionMinimumTLSVersion)\s*<\/key>/;

const LOG_CALL = /\b(?:print|debugPrint|dump|NSLog)\s*\(/;
const OS_LOG_CALL = /\b(?:os_log|[A-Za-z_]*[lL]ogger\s*\.\s*(?:log|trace|debug|info|notice|warning|error|fault|critical))\s*\(/;
const PUBLIC_PRIVACY = /\bprivacy\s*:\s*\.public\b/;

const UNARCHIVE_UNSAFE = /\bNSKeyedUnarchiver\s*\.\s*(?:unarchiveObject\s*\(|unarchiveTopLevelObjectWithData\s*\()/;
const SECURE_CODING_OFF = /\brequiresSecureCoding\s*=\s*false\b/;

const SQL_UPPER = /"\s*(?:SELECT\b[^"]*?\bFROM\b|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b|DROP\s+TABLE\b)/;
const SQL_LOOSE = /"\s*(?:select\b[^"]*?\bfrom\b|insert\s+into\b|update\s+\w+\s+set\b|delete\s+from\b|drop\s+table\b)/i;
const SQL_SHAPE = /\*|\bwhere\b|\bvalues\b|\bjoin\b|\border\s+by\b|\blimit\b|\bset\s+\w+\s*=/i;
const STRING_LITERAL = /^"(?:[^"\\]|\\.)*"/;
const NSPREDICATE_FORMAT = /\bNSPredicate\s*\(\s*format\s*:\s*("[SI]")/;

const WEBVIEW_JS = /\b(?:evaluateJavaScript|loadHTMLString)\s*\(|\bWKUserScript\s*\(\s*source\s*:/;
const WEBVIEW_LOAD = /\b(?:webView|[A-Za-z_]*[wW]ebView)\s*\.\s*(?:load|loadRequest)\s*\(/;
const LINK_ENTRY = /func\s+application\s*\(\s*_[^)]*\bopen\s+url\b|\.onOpenURL\b|\bcontinue\s+userActivity\b|didReceiveRemoteNotification|handleDeepLink|handleIncomingURL|func\s+scene\s*\(\s*_[^)]*openURLContexts/;
const HOST_CHECK = /\ballowedHosts?\b|\.host\s*(?:==|!=|\?\?|\bin\b)|\bhost\s*(?:==|!=)|\bscheme\s*==|\ballowList\b|\.contains\s*\(\s*(?:url|components)\??\.host/;

const WEAK_HASH = /\b(?:Insecure\s*\.\s*(?:MD5|SHA1)|CC_MD5\s*\(|CC_SHA1\s*\(|kCCHmacAlg(?:MD5|SHA1))\b/;
const WEAK_CIPHER = /\b(?:kCCAlgorithm(?:DES|3DES|RC2|RC4|CAST)|kCCOptionECBMode)\b/;

const WEAK_RANDOM = /\b(?:arc4random(?:_uniform)?|drand48)\s*\(|\brandom\s*\(\s*\)|\b(?:Int|UInt|UInt8|UInt32|UInt64|Double)\s*\.\s*random\s*\(|\.(?:randomElement|shuffled)\s*\(/;
const SECURE_RANDOM = /\bSecRandomCopyBytes\b|\bSystemRandomNumberGenerator\b|\bSymmetricKey\s*\(\s*size\b/;

const LOCAL_AUTH = /\.evaluatePolicy\s*\(/;
const KEYCHAIN_ACCESS_CONTROL = /\bSecAccessControlCreateWithFlags\b|\bkSecAttrAccessControl\b|\bkSecUseAuthenticationContext\b/;

export function createSwiftRules() {
  function analyze({ file, language, sourceLines }) {
    const isSwift = language === 'swift';
    const isPlist = /\.plist$/i.test(file.path);
    if (!isSwift && !isPlist) return [];

    const { lines } = linesFor(file, sourceLines);
    const { found, report } = createReporter();
    const text = (from, to) => lines.slice(Math.max(0, from), to + 1).join('\n');

    for (const change of file.changes ?? []) {
      if (change.side !== 'added' || COMMENT_LINE.test(change.text)) continue;
      const index = change.line - 1;

      if (isPlist) {
        const around = text(index, index + 3);
        const broad = ATS_BROAD.exec(change.text);
        if (broad && /<true\s*\/>/.test(around)) {
          report('SW-603', change, `${broad[1]} turns off App Transport Security, so the app can load plain-HTTP and weakly encrypted traffic; remove it and list only the specific hosts that need an exception`);
        }
        const domain = ATS_DOMAIN_HTTP.exec(change.text);
        if (domain && /<true\s*\/>/.test(around)) {
          report('SW-603', change, `${domain[1]} lets this domain use plain HTTP; confirm the host is trusted and cannot be moved to HTTPS`, LOWER);
        }
        if (ATS_MIN_TLS.test(change.text) && /<string>\s*TLSv1\.[01]\s*<\/string>/.test(around)) {
          report('SW-603', change, 'The ATS exception allows TLS 1.0 or 1.1, which are deprecated and breakable; require TLS 1.2 or later', LOWER);
        }
        continue;
      }

      const start = statementStart(lines, index);
      const statement = readStatement(text(start, start + MAX_STATEMENT_LINES - 1));
      const key = (ruleId) => `${ruleId}:s${start}`;
      const near = (before, after = 0) => text(index - before, index + after);

      // SW-601: secrets and personal data in storage that is not the Keychain.
      if (USER_DEFAULTS_WRITE.test(statement.masked) && (SENSITIVE.test(statement.raw) || holdsSensitiveValue(statement))) {
        report('SW-601', change, 'A secret-looking value is saved to UserDefaults, which is a plain, unencrypted property list that is included in backups; store tokens and passwords in the Keychain', {}, key('SW-601'));
      }
      const appStorage = APP_STORAGE.exec(statement.raw);
      if (appStorage && SENSITIVE.test(appStorage[1])) {
        report('SW-601', change, '@AppStorage keeps this value in UserDefaults, in plain text; store tokens and passwords in the Keychain', {}, key('SW-601'));
      }
      if (KEYCHAIN_ALWAYS.test(statement.masked)) {
        report('SW-601', change, 'kSecAttrAccessibleAlways makes the Keychain item readable even while the device is locked (and the constant is deprecated); use kSecAttrAccessibleWhenUnlockedThisDeviceOnly or AfterFirstUnlock', {}, key('SW-601'));
      }
      if (FILE_PROTECTION_NONE.test(statement.masked)) {
        report('SW-601', change, 'File protection is set to none, so the file is readable while the device is locked; use complete or completeUnlessOpen protection for anything sensitive', {}, key('SW-601'));
      }
      if (PLAIN_FILE_WRITE.test(statement.masked) && holdsSensitiveValue(statement)) {
        report('SW-601', change, 'A secret-looking value is written to a plain file; use the Keychain, or write with .completeFileProtection and keep the file out of backups', LOWER, key('SW-601'));
      }

      // SW-602: certificate checks that accept every server.
      if (USE_CREDENTIAL.test(statement.masked) && TRUST_CREDENTIAL.test(statement.masked)) {
        const enclosing = text(index - 25, index + 4);
        if (!TRUST_EVALUATION.test(enclosing)) {
          report('SW-602', change, 'The URLSession delegate trusts whatever certificate the server presents (URLCredential(trust:) without evaluating the trust first), which allows man-in-the-middle attacks; call SecTrustEvaluateWithError or use pinning, or return .performDefaultHandling', {}, key('SW-602'));
        }
      }
      if (DISABLED_TRUST.test(statement.masked)) {
        report('SW-602', change, 'DisabledTrustEvaluator turns off certificate validation for these hosts; use the default or a pinned evaluator, and keep this out of release builds', {}, key('SW-602'));
      }

      // SW-604: secrets written to logs.
      if (LOG_CALL.test(statement.masked) && holdsSensitiveValue(statement)) {
        report('SW-604', change, 'A secret-looking value is printed or logged; print and NSLog output is readable from the device console, so log a redacted form or nothing', {}, key('SW-604'));
      }
      if (OS_LOG_CALL.test(statement.masked) && PUBLIC_PRIVACY.test(statement.raw) && holdsSensitiveValue(statement)) {
        report('SW-604', change, 'privacy: .public writes a secret-looking value to the unified log in clear text; keep the default (private) or use .sensitive(mask: .hash)', {}, key('SW-604'));
      }

      // SW-605: object graphs decoded without secure coding.
      if (UNARCHIVE_UNSAFE.test(statement.masked) || SECURE_CODING_OFF.test(statement.masked)) {
        report('SW-605', change, 'NSKeyedUnarchiver is decoding without secure coding, so stored or received data can instantiate arbitrary classes; use unarchivedObject(ofClass:from:) and keep requiresSecureCoding on', {}, key('SW-605'));
      }

      // SW-606: SQL and predicates built from interpolated or concatenated strings.
      const predicate = NSPREDICATE_FORMAT.exec(statement.masked);
      if (predicate && predicate[1] === '"I"') {
        report('SW-606', change, 'NSPredicate(format:) is built with string interpolation; pass values as arguments (%@) so input cannot change the predicate', {}, key('SW-606'));
      }
      const sqlStart = SQL_UPPER.exec(statement.raw) ?? SQL_LOOSE.exec(statement.raw);
      if (sqlStart) {
        const literal = STRING_LITERAL.exec(statement.raw.slice(sqlStart.index));
        const after = literal ? statement.raw.slice(sqlStart.index + literal[0].length) : '';
        if (literal && (SQL_UPPER.test(literal[0]) || SQL_SHAPE.test(literal[0])) && (/\\\(/.test(literal[0]) || /^\s*\+\s*[A-Za-z_(]/.test(after))) {
          report('SW-606', change, 'SQL text is built with string interpolation or concatenation; bind values as parameters (?, :name or the library\'s argument list) instead', {}, key('SW-606'));
        }
      }

      // SW-607: JavaScript or HTML assembled from strings in a web view.
      if (WEBVIEW_JS.test(statement.masked) && (statement.masked.includes('"I"') || /"S"\s*\+|\+\s*"S"|\+\s*[A-Za-z_]/.test(statement.masked))) {
        report('SW-607', change, 'JavaScript or HTML for a web view is assembled from variables; if any part is user, server or deep-link text, it can run script inside the page. Pass data with callAsyncJavaScript arguments or escape it', LOWER, key('SW-607'));
      }

      // SW-608: deep-link or notification URLs loaded into a web view with no host check.
      if (WEBVIEW_LOAD.test(statement.masked) && !/URL\s*\(\s*string\s*:\s*"S"/.test(statement.masked)) {
        const before = near(30);
        if (LINK_ENTRY.test(before) && !HOST_CHECK.test(near(30, 6))) {
          report('SW-608', change, 'A URL that arrives through a deep link, universal link or push payload is loaded into a web view with no scheme or host check; compare the host against an allow-list first', LOWER, key('SW-608'));
        }
      }

      // SW-609: broken hashes and ciphers.
      if (WEAK_CIPHER.test(statement.masked)) {
        report('SW-609', change, 'DES, 3DES, RC2/RC4 or ECB mode is weak or leaks patterns; use AES-GCM (CryptoKit AES.GCM) instead', {}, key('SW-609'));
      }
      if (WEAK_HASH.test(statement.masked)) {
        report('SW-609', change, 'MD5 and SHA-1 are broken for security use (passwords, signatures, integrity checks); use SHA-256 or better, and a password hash (PBKDF2, scrypt, Argon2) for passwords', LOWER, key('SW-609'));
      }

      // SW-610: predictable random numbers for tokens and keys.
      if (WEAK_RANDOM.test(statement.masked) && !SECURE_RANDOM.test(statement.masked)) {
        const context = `${near(3)} ${statement.raw}`;
        if (RANDOM_SENSITIVE.test(context)) {
          report('SW-610', change, 'A token, key, salt or one-time code looks to be generated from a non-cryptographic random source; use SecRandomCopyBytes or CryptoKit (SymmetricKey, SystemRandomNumberGenerator is acceptable for non-secret use only)', LOWER, key('SW-610'));
        }
      }

      // SW-611: a biometric prompt as the only gate.
      if (LOCAL_AUTH.test(statement.masked)) {
        if (!KEYCHAIN_ACCESS_CONTROL.test(text(0, lines.length - 1))) {
          report('SW-611', change, 'LAContext.evaluatePolicy only returns true or false to your own code, so a hooked app can skip it; guard the secret itself with a Keychain item that needs biometrics (SecAccessControl with .biometryCurrentSet)', SUSPICIOUS, key('SW-611'));
        }
      }
    }

    return found.map((item) => ({ ...item, evidence: clip(item.evidence) }));
  }

  return { analyze };
}
