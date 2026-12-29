//! `URI->new($s)->as_string` of URI.pm 5.27 (the version biber 2.24 bundles),
//! which biber applies to every `uri` field and list item in the .bbl.
//!
//! What it does, in URI.pm's order: strip `<URL:…>`, `<…>` and `"…"`
//! wrapping and surrounding white space; for schemes whose class is a
//! `URI::_server` (http, https, ftp, …) IDNA-encode a host that holds
//! characters outside the URI character set; percent-encode (UTF-8, upper
//! case hex) every character that is not reserved, unreserved, `%` or `#`
//! (so `[`, `]`, space, `<`, `>`, `\`, `{`, `}`, `|`, `^`, `` ` `` and `"` are
//! encoded and `%` never is); finally put `[`/`]` back in the host part
//! (`_fix_uric_escape_for_host_part`).

const RESERVED: &[u8] = b";/?:@&=+$,";
const MARK: &[u8] = b"-_.!~*'()";

/// A character of URI.pm's `$uric` (reserved without brackets, unreserved, `%`).
fn is_uric(c: char) -> bool {
    c.is_ascii_alphanumeric() || (c.is_ascii() && (RESERVED.contains(&(c as u8)) || MARK.contains(&(c as u8)) || c == '%'))
}

/// `$uric4host`: `$uric` plus `[` and `]`.
fn is_uric4host(c: char) -> bool {
    is_uric(c) || c == '[' || c == ']'
}

/// Schemes implemented by a `URI::_server` subclass in URI 5.27.
const SERVER_SCHEMES: &[&str] = &[
    "ftp", "gopher", "http", "https", "icap", "icaps", "ldap", "ldaps", "mms", "news", "nntp", "nntps", "pop", "rlogin", "rsync", "rtsp", "rtspu", "sftp", "sip", "sips", "snews", "ssh",
    "telnet", "tn3270",
];

/// Length of a leading `$scheme_re:` (`[a-zA-Z][a-zA-Z0-9.+\-]*:`), the colon included.
fn scheme_len(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    if !b.first().is_some_and(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let n = b.iter().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'+' | b'-')).count();
    (b.get(n) == Some(&b':')).then_some(n + 1)
}

/// Split `^((?:$scheme_re:)?)//([^/?\#]*)(.*)$` into (scheme part, authority, rest).
fn split_authority(s: &str) -> Option<(&str, &str, &str)> {
    let sl = scheme_len(s).unwrap_or(0);
    let after = s[sl..].strip_prefix("//")?;
    let end = after.find(['/', '?', '#']).unwrap_or(after.len());
    Some((&s[..sl], &after[..end], &after[end..]))
}

/// Remove a trailing `:\d+` port, returning (host, port).
fn split_port(host: &str) -> (&str, &str) {
    if let Some(p) = host.rfind(':') {
        let digits = &host[p + 1..];
        if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
            return (&host[..p], &host[p..]);
        }
    }
    (host, "")
}

/// `URI->new($s)->as_string`.
///
/// Precondition: `s` is NFC (biber passes `NFC($value)`). Returns the URI
/// as URI.pm would print it; never fails (where URI.pm's IDNA encoding
/// croaks, the host is left to plain percent-encoding, as URI.pm does).
pub fn uri_as_string(s: &str) -> String {
    let mut u: &str = s;
    // s/^<(?:URL:)?(.*)>$/$1/; s/^"(.*)"$/$1/  (`.` does not match a newline)
    if u.len() >= 2 && u.starts_with('<') && u.ends_with('>') && !u[1..u.len() - 1].contains('\n') {
        u = &u[1..u.len() - 1];
        u = u.strip_prefix("URL:").unwrap_or(u);
    }
    if u.len() >= 2 && u.starts_with('"') && u.ends_with('"') && !u[1..u.len() - 1].contains('\n') {
        u = &u[1..u.len() - 1];
    }
    let u = u.trim_matches(char::is_whitespace);
    let scheme = scheme_len(u).map(|n| u[..n - 1].to_ascii_lowercase());
    let mut str = u.to_string();
    // URI::_server::_uric_escape
    if scheme.as_deref().is_some_and(|sc| SERVER_SCHEMES.contains(&sc)) {
        if let Some((sch, auth, rest)) = split_authority(&str) {
            let (ui, host) = match auth.rfind('@') {
                Some(p) => (&auth[..=p], &auth[p + 1..]),
                None => ("", auth),
            };
            let (host, port) = split_port(host);
            if host.chars().any(|c| !is_uric4host(c)) {
                if let Some(h) = idna_encode(host) {
                    str = format!("{}//{}{}{}{}", sch, ui, h, port, rest);
                }
            }
        }
    }
    // URI::_uric_escape
    let mut out = String::with_capacity(str.len() + 8);
    let mut buf = [0u8; 4];
    for c in str.chars() {
        if is_uric(c) || c == '#' {
            out.push(c);
        } else {
            for b in c.encode_utf8(&mut buf).bytes() {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    fix_uric_escape_for_host_part(out)
}

fn unescape_brackets(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(p) = rest.find('%') {
        out.push_str(&rest[..p]);
        let t = &rest[p..];
        if t.len() >= 3 && t[1..3].eq_ignore_ascii_case("5B") {
            out.push('[');
            rest = &t[3..];
        } else if t.len() >= 3 && t[1..3].eq_ignore_ascii_case("5D") {
            out.push(']');
            rest = &t[3..];
        } else {
            out.push('%');
            rest = &t[1..];
        }
    }
    out.push_str(rest);
    out
}

/// `_fix_uric_escape_for_host_part`.
fn fix_uric_escape_for_host_part(s: String) -> String {
    if !s.contains('%') {
        return s;
    }
    if ["data:", "ldapi:", "urn:", "sqlite:", "sqlite3:"].iter().any(|p| s.starts_with(p)) {
        return s;
    }
    if s.starts_with("mailto:") {
        return unescape_brackets(&s);
    }
    let Some((_, orig, _)) = split_authority(&s) else { return s };
    if orig.is_empty() {
        return s;
    }
    let (user, host) = match orig.rfind('@') {
        Some(p) => (&orig[..=p], &orig[p + 1..]),
        None => ("", orig),
    };
    let (host, port) = split_port(host);
    let new = format!("{}{}{}", user, unescape_brackets(host), port);
    let orig = orig.to_string();
    s.replacen(&orig, &new, 1)
}

/// `URI::_idna::encode`: `None` where it croaks.
fn idna_encode(domain: &str) -> Option<String> {
    let mut labels: Vec<&str> = domain.split('.').collect();
    let mut last_empty = false;
    if labels.len() > 1 && labels.last() == Some(&"") {
        labels.pop();
        last_empty = true;
    }
    let mut out: Vec<String> = Vec::with_capacity(labels.len() + 1);
    for l in labels {
        out.push(to_ascii(l)?);
    }
    if last_empty {
        out.push(String::new());
    }
    Some(out.join("."))
}

fn check_size(l: String) -> Option<String> {
    let n = l.chars().count();
    (n > 0 && n <= 63).then_some(l)
}

/// `URI::_idna::ToASCII` (nameprep is only `lc` there).
fn to_ascii(label: &str) -> Option<String> {
    if label.is_ascii() {
        return check_size(label.to_string());
    }
    let label = crate::unicode::lc(label);
    if label.is_ascii() {
        return check_size(label);
    }
    if label.starts_with("xn--") {
        return None;
    }
    check_size(format!("xn--{}", encode_punycode(&label)))
}

/// RFC 3492 punycode, as `URI::_punycode::encode_punycode`.
fn encode_punycode(input: &str) -> String {
    const BASE: u32 = 36;
    const TMIN: u32 = 1;
    const TMAX: u32 = 26;
    const SKEW: u32 = 38;
    const DAMP: u32 = 700;
    fn adapt(mut delta: u32, numpoints: u32, first: bool) -> u32 {
        delta = if first { delta / DAMP } else { delta / 2 };
        delta += delta / numpoints;
        let mut k = 0;
        while delta > ((BASE - TMIN) * TMAX) / 2 {
            delta /= BASE - TMIN;
            k += BASE;
        }
        k + (((BASE - TMIN + 1) * delta) / (delta + SKEW))
    }
    fn code_point(d: u32) -> char {
        if d <= 25 { (b'a' + d as u8) as char } else { (b'0' + (d - 26) as u8) as char }
    }
    let cps: Vec<u32> = input.chars().map(|c| c as u32).collect();
    let mut out: String = input.chars().filter(|c| c.is_ascii()).collect();
    let b = out.len() as u32;
    let mut h = b;
    if b > 0 && (h as usize) < cps.len() {
        out.push('-');
    }
    let (mut n, mut delta, mut bias) = (128u32, 0u32, 72u32);
    while (h as usize) < cps.len() {
        let m = cps.iter().copied().filter(|&c| c >= n).min().unwrap_or(n);
        delta = delta.wrapping_add((m - n).wrapping_mul(h + 1));
        n = m;
        for &c in &cps {
            if c < n {
                delta = delta.wrapping_add(1);
            }
            if c == n {
                let mut q = delta;
                let mut k = BASE;
                loop {
                    let t = if k <= bias { TMIN } else if k >= bias + TMAX { TMAX } else { k - bias };
                    if q < t {
                        break;
                    }
                    out.push(code_point(t + ((q - t) % (BASE - t))));
                    q = (q - t) / (BASE - t);
                    k += BASE;
                }
                out.push(code_point(q));
                bias = adapt(delta, h + 1, h == b);
                delta = 0;
                h += 1;
            }
        }
        delta = delta.wrapping_add(1);
        n += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::uri_as_string;

    #[test]
    fn uri_pm_cases() {
        for (i, o) in [
            ("http://example.com/%zz/%4/%", "http://example.com/%zz/%4/%"),
            ("https://münchen.de/straße?q=ä#frag", "https://xn--mnchen-3ya.de/stra%C3%9Fe?q=%C3%A4#frag"),
            ("http://[::1]:8080/path[1]", "http://[::1]:8080/path%5B1%5D"),
            ("mailto:foo[at]bar.com?subject=%5Bx%5D", "mailto:foo[at]bar.com?subject=[x]"),
            ("<URL:http://example.com/w>", "http://example.com/w"),
            ("\"http://example.com/q\"", "http://example.com/q"),
            ("urn:isbn:978-3-16[1]", "urn:isbn:978-3-16%5B1%5D"),
            ("ftp://user:pässword@ftp.exämple.org:21/file name.txt", "ftp://user:p%C3%A4ssword@ftp.xn--exmple-cua.org:21/file%20name.txt"),
            ("http://例子.测试/路径", "http://xn--fsqu00a.xn--0zwm56d/%E8%B7%AF%E5%BE%84"),
            ("http://ÄÖÜ.com", "http://xn--4ca0bs.com"),
            ("http://münchen.de:8a/", "http://xn--mnchen-3ya.de:8a/"),
            ("https://sub.Ümlaut.example.com./x", "https://sub.xn--mlaut-jva.example.com./x"),
        ] {
            assert_eq!(uri_as_string(i), o, "{}", i);
        }
    }
}
