//! Pseudonymous client identity.
//!
//! The edge Worker never forwards a client IP. It sends two keyed hashes:
//! `x-client-cell` (the /24 or /48 network) and `x-client-id` (the address).
//! We fold them into a synthetic ULA IPv6 so jschan's ban/ratelimit logic keeps
//! working unchanged:
//!
//!   fdCC:CCCC:CCCC:CCCC : IIII:IIII:IIII:IIII
//!   └── 56 bits of cell ┘ └── 64 bits of client id ┘
//!
//! jschan's /48 and /64 "ranges" therefore map onto the real network cell and
//! its per-address hash onto one client, while no real address reaches the
//! engine, its database or its logs.
//!
//! Requests without those headers (direct origin hits, Tor) are flagged as an
//! anonymizer (`T1`) so jschan routes them through its block-bypass captcha.

use std::net::Ipv6Addr;

use sha2::{Digest, Sha256};

pub struct Ident {
    pub ip: Option<Ipv6Addr>,
    pub country: &'static str,
}

fn hex_bytes(v: &str) -> Option<Vec<u8>> {
    let v = v.trim();
    if v.len() < 8 || v.len() > 128 {
        return None;
    }
    hex::decode(v).ok()
}

fn stretch(secret: &[u8], label: &[u8], input: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(secret);
    h.update(label);
    h.update(input);
    h.finalize().into()
}

pub fn from_headers(secret: &[u8], cell: Option<&str>, client: Option<&str>, tor: bool) -> Ident {
    if tor {
        return Ident {
            ip: None,
            country: "T1",
        };
    }
    let (Some(cell), Some(client)) = (cell.and_then(hex_bytes), client.and_then(hex_bytes)) else {
        return Ident {
            ip: None,
            country: "T1",
        };
    };
    let c = stretch(secret, b"cell", &cell);
    let i = stretch(secret, b"client", &client);
    let mut b = [0u8; 16];
    b[0] = 0xfd;
    b[1..8].copy_from_slice(&c[..7]);
    b[8..16].copy_from_slice(&i[..8]);
    Ident {
        ip: Some(Ipv6Addr::from(b)),
        country: "XX",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_cell_shares_prefix() {
        let a = from_headers(b"s", Some("aabbccddeeff"), Some("01020304"), false)
            .ip
            .unwrap();
        let b = from_headers(b"s", Some("aabbccddeeff"), Some("05060708"), false)
            .ip
            .unwrap();
        assert_eq!(a.segments()[..4], b.segments()[..4]);
        assert_ne!(a, b);
        assert_eq!(a.segments()[0] >> 8, 0xfd);
    }

    #[test]
    fn missing_headers_is_anonymizer() {
        let i = from_headers(b"s", None, Some("01020304"), false);
        assert!(i.ip.is_none());
        assert_eq!(i.country, "T1");
    }
}
