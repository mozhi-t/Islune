//! The invitation capability authenticates the rendezvous, never the transfer.
//! The grant key additionally requires the private half of the approved device.
//! Only the two native processes ever see this key or the decrypted credentials.
use super::{CoreResult, encryption, invalid};
use hkdf::Hkdf;
use ring::{agreement, rand::SystemRandom};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub(super) type Secret = Zeroizing<[u8; 32]>;
pub(super) const REPLY_SIZE: usize = 24 + 32 + 16;
pub(super) const REQUEST: &[u8] = b"islune/pair/v1/request";
pub(super) const CANCEL: &[u8] = b"islune/pair/v1/cancel";
const OFFER: &[u8] = b"islune/pair/v1/offer";
const GRANT: &[u8] = b"islune/pair/v1/grant";
const RECEIPT: &[u8] = b"islune/pair/v1/receipt";

#[derive(Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Offer {
    Waiting { source: [u8; 32], reply: String },
    Granted { target: [u8; 32], data: String },
    Used { proof: String },
    Cancelled,
}

impl Offer {
    pub(super) fn encode(&self, secret: &Secret) -> CoreResult<Vec<u8>> {
        let raw = Zeroizing::new(serde_json::to_vec(self)?);
        encryption::seal(secret, &raw, OFFER)
    }

    pub(super) fn decode(secret: &Secret, bytes: &[u8]) -> CoreResult<Self> {
        let plain = Zeroizing::new(encryption::open(secret, bytes, OFFER).map_err(|_| invalid())?);
        serde_json::from_slice(&plain).map_err(|_| invalid())
    }
}

pub(super) struct Ephemeral {
    private: agreement::EphemeralPrivateKey,
    pub public: [u8; 32],
}

impl Ephemeral {
    pub(super) fn generate() -> CoreResult<Self> {
        let private =
            agreement::EphemeralPrivateKey::generate(&agreement::X25519, &SystemRandom::new())
                .map_err(|_| invalid())?;
        let public = private.compute_public_key().map_err(|_| invalid())?;
        Ok(Self {
            public: public.as_ref().try_into().map_err(|_| invalid())?,
            private,
        })
    }

    pub(super) fn agree(
        self,
        peer: [u8; 32],
        sender: bool,
        capability: &Secret,
        read_url: &str,
    ) -> CoreResult<Channel> {
        let (source, target) = if sender {
            (self.public, peer)
        } else {
            (peer, self.public)
        };
        let peer = agreement::UnparsedPublicKey::new(&agreement::X25519, peer);
        let context = Sha256::new()
            .chain_update(b"islune/pair/v1")
            .chain_update(source)
            .chain_update(target)
            .chain_update(read_url.as_bytes())
            .finalize();
        agreement::agree_ephemeral(self.private, &peer, |shared| {
            let hkdf = Hkdf::<Sha256>::new(Some(capability.as_ref()), shared);
            let mut key = Zeroizing::new([0; 32]);
            let mut digits = [0; 4];
            hkdf.expand_multi_info(&[&context, b"key"], key.as_mut())
                .map_err(|_| invalid())?;
            hkdf.expand_multi_info(&[&context, b"compare"], &mut digits)
                .map_err(|_| invalid())?;
            let code = format!("{:08}", u32::from_be_bytes(digits) % 100_000_000);
            Ok(Channel { target, key, code })
        })
        .map_err(|_| invalid())?
    }
}

pub(super) struct Channel {
    pub target: [u8; 32],
    pub code: String,
    key: Secret,
}

impl Channel {
    pub(super) fn grant(&self, bytes: &[u8]) -> CoreResult<Offer> {
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
        Ok(Offer::Granted {
            target: self.target,
            data: URL_SAFE_NO_PAD.encode(encryption::seal(&self.key, bytes, GRANT)?),
        })
    }

    pub(super) fn open(&self, target: [u8; 32], encoded: &str) -> CoreResult<Zeroizing<Vec<u8>>> {
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
        if target != self.target {
            return Err(super::used());
        }
        let bytes = URL_SAFE_NO_PAD.decode(encoded).map_err(|_| invalid())?;
        encryption::open(&self.key, &bytes, GRANT)
            .map(Zeroizing::new)
            .map_err(|_| invalid())
    }

    pub(super) fn receipt(&self) -> CoreResult<Offer> {
        Ok(Offer::Used {
            proof: hex::encode(encryption::seal(&self.key, &self.target, RECEIPT)?),
        })
    }

    pub(super) fn accepts(&self, proof: &str) -> bool {
        hex::decode(proof)
            .ok()
            .and_then(|bytes| encryption::open(&self.key, &bytes, RECEIPT).ok())
            .is_some_and(|bytes| bytes == self.target)
    }
}
