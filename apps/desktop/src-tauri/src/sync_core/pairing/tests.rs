use super::super::{ProviderConfig, S3Config};
use super::*;
use wire::Ephemeral;
use zeroize::Zeroizing;

fn ticket(expires: i64) -> Ticket {
    let id = Uuid::new_v4();
    Ticket {
        id,
        expires,
        capability: encryption::random_key(),
        read_url: Zeroizing::new(format!(
            "https://store.test/bucket/vault/metadata/pairing/{expires}-{id}/offer?signature=test"
        )),
    }
}

#[test]
fn invitation_is_bounded_and_only_opens_its_scoped_urls() {
    let ticket = ticket(now() + TTL);
    let link = ticket.link().unwrap();
    assert!(!link.contains("store.test"));
    let parsed = Ticket::parse(&link).unwrap();
    assert_eq!(parsed.id, ticket.id);
    assert!(
        parsed
            .validate_pair(&ticket.read_url.replace("/offer?", "/request?"))
            .is_ok()
    );
    for invalid_url in [
        ticket
            .read_url
            .replace("store.test", "other.test")
            .replace("/offer?", "/request?"),
        ticket.read_url.replace("/offer?", "/outside?"),
        ticket
            .read_url
            .replace("https://", "http://")
            .replace("/offer?", "/request?"),
    ] {
        assert!(parsed.validate_pair(&invalid_url).is_err());
    }
    let mut tampered = link.clone();
    tampered.replace_range(39..40, if &link[39..40] == "x" { "a" } else { "x" });
    for raw in [
        "islune://sync",
        "file:///test",
        &tampered,
        &format!("{link}#fragment"),
        &format!("{}{}", transport::PREFIX, "A".repeat(5000)),
    ] {
        assert!(Ticket::parse(raw).is_err());
    }
}

#[test]
fn expired_or_future_invites_fail_before_network_and_gc_rejects_foreign_objects() {
    assert_eq!(
        Ticket::parse(&ticket(now() - 1).link().unwrap())
            .err()
            .unwrap()
            .code,
        "PAIRING_EXPIRED"
    );
    assert!(Ticket::parse(&ticket(now() + 3600).link().unwrap()).is_err());
    assert!(Ticket::parse(&ticket(i64::MIN).link().unwrap()).is_err());
    let expires = now() - 200;
    let base = format!("metadata/pairing/{expires}-{}", Uuid::new_v4());
    for suffix in ["offer", "request"] {
        assert_eq!(object_expiry(&format!("{base}/{suffix}")), Some(expires));
    }
    for path in [
        "metadata/pairing/1-not-a-session/offer",
        &format!("{base}/extra"),
        &format!("{base}/offer/abc"),
    ] {
        assert!(object_expiry(path).is_none());
    }
}

#[test]
fn possession_of_the_link_alone_does_not_open_a_grant_or_acknowledge_it() {
    let ticket = ticket(now() + TTL);
    let a = Ephemeral::generate().unwrap();
    let b = Ephemeral::generate().unwrap();
    let source = a.public;
    let peer = b.public;
    let a = a
        .agree(peer, true, &ticket.capability, &ticket.read_url)
        .unwrap();
    let b = b
        .agree(source, false, &ticket.capability, &ticket.read_url)
        .unwrap();
    let other = Ephemeral::generate()
        .unwrap()
        .agree(source, false, &ticket.capability, &ticket.read_url)
        .unwrap();
    assert_eq!(a.code, b.code);
    let Offer::Granted { target, data } = a.grant(b"private").unwrap() else {
        panic!()
    };
    assert_eq!(&*b.open(target, &data).unwrap(), b"private");
    assert!(other.open(other.target, &data).is_err());
    assert!(other.open(target, &data).is_err());
    let Offer::Used { proof } = b.receipt().unwrap() else {
        panic!()
    };
    assert!(a.accepts(&proof));
    assert!(!other.accepts(&proof));
    assert!(
        Ephemeral::generate()
            .unwrap()
            .agree([0; 32], true, &ticket.capability, &ticket.read_url)
            .is_err()
    );
}

#[test]
fn presigned_reply_limits_size_and_only_bitiful_signs_request_limit() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            for (endpoint, limited) in [
                ("https://s3.bitiful.net", true),
                ("https://s3.bitiful.net.example.org", false),
            ] {
                let config = ProviderConfig::S3(S3Config {
                    bucket: "dummy".into(),
                    endpoint: endpoint.into(),
                    ..Default::default()
                });
                let provider = config
                    .connect(r#"{"access_key":"example","secret_key":"example"}"#)
                    .await
                    .unwrap();
                let (get, put) = provider
                    .pairing_urls(
                        "offer",
                        "request",
                        wire::REPLY_SIZE,
                        Duration::from_secs(600),
                    )
                    .await
                    .unwrap();
                assert!(get.contains("X-Amz-Expires=600"));
                assert_eq!(put.contains("x-bitiful-max-requests=4"), limited);
                let url = reqwest::Url::parse(&put).unwrap();
                assert!(url.query_pairs().any(|(k, v)| k == "X-Amz-SignedHeaders"
                    && v.split(';').any(|h| h == "content-length")));
            }
        });
}
