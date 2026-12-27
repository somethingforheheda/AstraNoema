//! One-use registration questions shared with the Python server.
//! Each call uses its own immediate transaction in the primary database.
//! Commit Ok(false) before reporting the validation error to the client.
use crate::common::*;
use flate2::{write::ZlibEncoder, Compression};
use rand::{rngs::OsRng, Rng};
use std::io::Write;
use subtle::ConstantTimeEq;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS site_questions (
    id TEXT PRIMARY KEY, peer TEXT NOT NULL, proof TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS site_question_expiry ON site_questions(expires);
CREATE TABLE IF NOT EXISTS site_attempts (
    peer TEXT NOT NULL, step TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS site_attempt_window ON site_attempts(peer,step,expires);
CREATE INDEX IF NOT EXISTS site_attempt_expiry ON site_attempts(expires);
";

// Five-bit rows in display order, for 0..9, +, = and ?. No font or image service.
const GLYPHS: [[u8; 7]; 13] = [
    [14, 17, 19, 21, 25, 17, 14],
    [4, 12, 4, 4, 4, 4, 14],
    [14, 17, 1, 2, 4, 8, 31],
    [30, 1, 1, 14, 1, 1, 30],
    [2, 6, 10, 18, 31, 2, 2],
    [31, 16, 16, 30, 1, 1, 30],
    [14, 16, 16, 30, 17, 17, 14],
    [31, 1, 2, 4, 8, 8, 8],
    [14, 17, 17, 14, 17, 17, 14],
    [14, 17, 17, 15, 1, 1, 14],
    [0, 4, 4, 31, 4, 4, 0],
    [0, 0, 31, 0, 31, 0, 0],
    [14, 17, 1, 2, 4, 0, 4],
];

fn image(left: usize, right: usize) -> Result<String> {
    const WIDTH: usize = 160;
    const HEIGHT: usize = 48;
    let mut pixels = vec![250; (WIDTH + 1) * HEIGHT];
    for line in pixels.chunks_exact_mut(WIDTH + 1) {
        line[0] = 0;
    }
    for (i, glyph) in [left / 10, left % 10, 10, right, 11, 12]
        .into_iter()
        .enumerate()
    {
        for (y, row) in GLYPHS[glyph].iter().enumerate() {
            for x in 0..5 {
                if row & (16 >> x) != 0 {
                    for dy in 0..4 {
                        let start = (10 + y * 4 + dy) * (WIDTH + 1) + 1 + 10 + i * 24 + x * 4;
                        pixels[start..start + 4].fill(32);
                    }
                }
            }
        }
    }

    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut chunk = |kind: &[u8], data: &[u8]| {
        png.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let offset = png.len();
        png.extend_from_slice(kind);
        png.extend_from_slice(data);
        png.extend_from_slice(&crc32fast::hash(&png[offset..]).to_be_bytes());
    };
    chunk(
        b"IHDR",
        &[0, 0, 0, WIDTH as u8, 0, 0, 0, HEIGHT as u8, 8, 0, 0, 0, 0],
    );
    let mut z = ZlibEncoder::new(Vec::new(), Compression::default());
    z.write_all(&pixels)?;
    chunk(b"IDAT", &z.finish()?);
    chunk(b"IEND", &[]);
    Ok(format!("data:image/png;base64,{}", B64.encode(png)))
}

// Only the transport supplies peer. Both servers use the same rolling minute.
fn attempt(db: &Db, peer: &str, step: &str, limit: i64, stamp: i64) -> Result<String> {
    ensure(
        !db.is_autocommit() && !peer.is_empty() && peer.len() <= 128 && peer.is_ascii(),
        503,
        "服务暂时不可用",
    )?;
    let key = digest(format!("site-registration/{peer}"));
    let (count, expiry): (i64, Option<i64>) = db.query_row(
        "SELECT COUNT(*), MIN(expires) FROM site_attempts WHERE peer=? AND step=? AND expires>?",
        params![key, step, stamp],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if count >= limit {
        let mut problem = err(429, "操作过于频繁，请稍后再试");
        problem.1["retryAfter"] = J::from((expiry.ok_or_else(internal)? - stamp + 999) / 1000);
        return Err(problem);
    }
    db.execute("DELETE FROM site_attempts WHERE expires<=?", [stamp])?;
    db.execute("DELETE FROM site_questions WHERE expires<=?", [stamp])?;
    db.execute(
        "INSERT INTO site_attempts(peer,step,expires) VALUES(?,?,?)",
        params![key, step, stamp + 60_000],
    )?;
    Ok(key)
}

pub fn challenge(db: &Db, peer: &str) -> Result<J> {
    let stamp = now();
    let key = attempt(db, peer, "challenge", 30, stamp)?;
    let left = OsRng.gen_range(10..90);
    let right = OsRng.gen_range(1..10);
    let id = uid();
    let expires = stamp + 180_000;
    db.execute(
        "INSERT INTO site_questions(id,peer,proof,expires) VALUES(?,?,?,?)",
        params![id, key, digest(format!("{id}:{}", left + right)), expires],
    )?;
    Ok(json!({
        "challengeId": id,
        "image": image(left, right)?,
        "alternative": format!("请计算 {left} + {right} 的结果"),
        "expiresAt": expires,
    }))
}

/// A wrong answer uses up the matching question. Other peers cannot cancel it.
pub fn consume(db: &Db, peer: &str, challenge_id: &str, answer: &str) -> Result<bool> {
    let stamp = now();
    let key = attempt(db, peer, "register", 12, stamp)?;
    if challenge_id.len() != 24 || !challenge_id.is_ascii() {
        return Ok(false);
    }
    let Some(proof) = maybe::<String>(
        db,
        "SELECT proof FROM site_questions WHERE id=? AND peer=? AND expires>?",
        params![challenge_id, key, stamp],
    )?
    else {
        return Ok(false);
    };
    db.execute("DELETE FROM site_questions WHERE id=?", [challenge_id])?;
    if answer.len() > 16 || !answer.is_ascii() {
        return Ok(false);
    }
    let answer = answer.trim_matches([' ', '\t', '\r', '\n']);
    Ok(answer.len() == 2
        && answer.bytes().all(|b| b.is_ascii_digit())
        && bool::from(
            proof
                .as_bytes()
                .ct_eq(digest(format!("{challenge_id}:{answer}")).as_bytes()),
        ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::ZlibDecoder;
    use std::io::Read;

    const PEER: &str = "192.0.2.1";
    const OTHER: &str = "2001:db8::2";

    fn database() -> Result<Db> {
        let db = Db::open_in_memory()?;
        db.execute_batch(SCHEMA)?;
        Ok(db)
    }

    fn answer(q: &J) -> String {
        let parts: Vec<_> = q["alternative"]
            .s()
            .split_whitespace()
            .filter_map(|s| s.parse::<u32>().ok())
            .collect();
        assert_eq!(parts.len(), 2);
        (parts[0] + parts[1]).to_string()
    }

    #[test]
    fn accessible_and_local_image() -> Result<()> {
        let mut db = database()?;
        let started = now();
        let q = tx(&mut db, true, |db| challenge(db, PEER))?;
        assert_eq!(q.entries().len(), 4);
        assert!((started + 180_000..=now() + 180_000).contains(&q["expiresAt"].n()));
        let body = B64
            .decode(
                q["image"]
                    .s()
                    .strip_prefix("data:image/png;base64,")
                    .unwrap(),
            )
            .unwrap();
        assert_eq!(&body[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(&body[16..24], &[0, 0, 0, 160, 0, 0, 0, 48]);
        let mut pixels = Vec::new();
        ZlibDecoder::new(&body[41..]).read_to_end(&mut pixels)?;
        assert_eq!(pixels.len(), 161 * 48);
        for i in 0..6 {
            let start = 11 + i * 24;
            assert!(pixels
                .chunks_exact(161)
                .any(|row| row[start..start + 20].iter().any(|v| *v < 64)));
        }
        let id = q["challengeId"].s();
        assert!(!tx(&mut db, true, |db| consume(
            db,
            OTHER,
            id,
            &answer(&q)
        ))?);
        assert!(tx(&mut db, true, |db| consume(db, PEER, id, &answer(&q)))?);
        assert!(!tx(&mut db, true, |db| consume(db, PEER, id, &answer(&q)))?);
        Ok(())
    }

    #[test]
    fn invalid_and_expired_are_consumed() -> Result<()> {
        let mut db = database()?;
        for bad in ["00", "", "１２", "12345678901234567"] {
            let q = tx(&mut db, true, |db| challenge(db, PEER))?;
            let id = q["challengeId"].s();
            assert!(!tx(&mut db, true, |db| consume(db, PEER, id, bad))?);
            assert!(!tx(&mut db, true, |db| consume(db, PEER, id, &answer(&q)))?);
        }
        let q = tx(&mut db, true, |db| challenge(db, PEER))?;
        db.execute("UPDATE site_questions SET expires=?", [now()])?;
        assert!(!tx(&mut db, true, |db| consume(
            db,
            PEER,
            q["challengeId"].s(),
            &answer(&q)
        ))?);
        assert_eq!(
            scalar::<i64>(&db, "SELECT count(*) FROM site_questions", [])?,
            0
        );
        Ok(())
    }

    #[test]
    fn missing_transaction_or_transport_peer_is_rejected() -> Result<()> {
        let mut db = database()?;
        assert_eq!(challenge(&db, PEER).unwrap_err().0, 503);
        for peer in ["", "无", &"a".repeat(129)] {
            assert_eq!(
                tx(&mut db, true, |db| challenge(db, peer)).unwrap_err().0,
                503
            );
        }
        assert_eq!(
            scalar::<i64>(&db, "SELECT COUNT(*) FROM site_attempts", [])?,
            0
        );
        Ok(())
    }

    #[test]
    fn sliding_window_is_per_peer_and_counts_missing_arguments() -> Result<()> {
        let mut db = database()?;
        for _ in 0..30 {
            tx(&mut db, true, |db| challenge(db, PEER))?;
        }
        let problem = tx(&mut db, true, |db| challenge(db, PEER)).unwrap_err();
        assert_eq!(problem.0, 429);
        assert!((1..=60).contains(&problem.1["retryAfter"].n()));
        for _ in 0..12 {
            assert!(!tx(&mut db, true, |db| consume(db, PEER, "", ""))?);
        }
        let problem = tx(&mut db, true, |db| consume(db, PEER, "", "")).unwrap_err();
        assert_eq!(problem.0, 429);
        let q = tx(&mut db, true, |db| challenge(db, OTHER))?;
        assert!(tx(&mut db, true, |db| consume(
            db,
            OTHER,
            q["challengeId"].s(),
            &answer(&q)
        ))?);
        db.execute("UPDATE site_attempts SET expires=?", [now()])?;
        let q = tx(&mut db, true, |db| challenge(db, PEER))?;
        assert!(tx(&mut db, true, |db| consume(
            db,
            PEER,
            q["challengeId"].s(),
            &answer(&q)
        ))?);
        assert_eq!(
            scalar::<i64>(&db, "SELECT count(*) FROM site_attempts", [])?,
            2
        );
        Ok(())
    }
}
