use super::*;
use crate::{auth::account, store::save};
use axum::{body::to_bytes, http::HeaderValue};

struct TestSite {
    root: PathBuf,
    site: Site,
    db: crate::site::Lease,
}
impl Drop for TestSite {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
impl TestSite {
    fn new(ws_id: &str) -> Self {
        let root = std::env::temp_dir().join(format!("bnt-files-{}", uid()));
        Self::in_directory(root, ws_id)
    }
    fn in_directory(root: PathBuf, ws_id: &str) -> Self {
        let site = Site::open(root.clone(), ws_id.to_owned(), true).unwrap();
        let db = site.db().unwrap();
        db.execute_batch(
            "INSERT INTO users(id,username,name,kind) VALUES \
             ('u_owner','owner','Owner','owner'),\
             ('u_admin','admin','Admin','admin'),\
             ('u_member','member','Member','member'),\
             ('u_guest','guest','Guest','guest'),\
             ('u_anon','!u_anon','Anon','anonymous');",
        )
        .unwrap();
        Self { root, site, db }
    }
    fn scope(&self, user: &str) -> Scope<'_> {
        let mut u = account(&self.db, user).unwrap();
        u.sid = format!("sess-{user}");
        Scope::new(&self.site, &self.db, u).unwrap()
    }
    fn public_scope(&self, link_id: &str) -> Scope<'_> {
        let u = Actor {
            id: "u_anon".into(),
            name: "Anon".into(),
            kind: "anonymous".into(),
            sid: "sess-anon".into(),
            share: link_id.into(),
            portrait: String::new(),
        };
        Scope::new(&self.site, &self.db, u).unwrap()
    }
    fn seed_asset_page(&self, bytes: &[u8], mime: &str) -> String {
        let owner = account(&self.db, "u_owner").unwrap();
        let asset_id = write_single(&self.site, &owner, bytes, mime).unwrap();
        self.db
            .execute(
                "INSERT OR REPLACE INTO media VALUES(?,?,?)",
                params![asset_id, "u_owner", now()],
            )
            .unwrap();
        let page = json!({
            "id": "p_media",
            "title": "Media",
            "parent": null,
            "blocks": [{"id": "b_asset", "type": "image", "asset": asset_id, "depth": 0}],
            "props": {},
            "created": 1000,
            "updated": 1000
        });
        let msg = json!({
            "label": "seed-media",
            "versions": {"pages": {}, "dbs": {}},
            "delta": {"pages": {"p_media": page}, "dbs": {}}
        });
        save(&self.scope("u_owner"), &msg, true).unwrap();
        self.db
            .execute_batch(
                "INSERT INTO acl VALUES('p_media','u_admin',4),('p_media','u_member',1),('p_media','u_guest',1);",
            )
            .unwrap();
        bump(&self.db).unwrap();
        asset_id
    }
    fn add_public_link(&self, link_id: &str) {
        self.db
            .execute(
                "INSERT INTO links VALUES(?,?,?,?,1,0,0,0,?,?,?)",
                params![
                    link_id,
                    digest(format!("code-{link_id}")),
                    "u_owner",
                    "p_media",
                    now() + DAY,
                    now(),
                    self.site.seal(&json!(format!("code-{link_id}"))).unwrap()
                ],
            )
            .unwrap();
        bump(&self.db).unwrap();
    }
}

fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
    let mut h = HeaderMap::new();
    for (k, v) in pairs {
        h.append(*k, HeaderValue::from_str(v).unwrap());
    }
    h
}

async fn read_body(res: Response) -> Vec<u8> {
    to_bytes(res.into_body(), 1 << 20).await.unwrap().to_vec()
}

#[test]
fn range_parsing_covers_single_suffix_open_and_invalid_inputs() {
    assert_eq!(range("bytes=0-3", 10), Some((0, 3)));
    assert_eq!(range("ByTeS=2-7", 10), Some((2, 7)));
    assert_eq!(range(" bytes=2-5 ", 10), Some((2, 5)));
    assert_eq!(range("bytes=2-999", 10), Some((2, 9)));
    assert_eq!(range("bytes=0-0", 1), Some((0, 0)));
    assert_eq!(range("bytes=-4", 10), Some((6, 9)));
    assert_eq!(range("bytes=-999", 10), Some((0, 9)));
    assert_eq!(range("bytes=-99999999999999999999999999999999", 10), None);
    assert_eq!(range("bytes=2-99999999999999999999999999999999", 10), None);
    assert_eq!(range(&format!("bytes={}-9", "0".repeat(65)), 10), None);
    assert_eq!(range("bytes=0-", 10), Some((0, 9)));
    assert_eq!(range("bytes=9-", 10), Some((9, 9)));
    assert_eq!(range("bytes=-0", 10), None);
    assert_eq!(range("bytes=10-", 10), None);
    assert_eq!(range("bytes=99999999999999999999999999999999-", 10), None);
    assert_eq!(range("bytes=5-2", 10), None);
    assert_eq!(range("bytes=-", 10), None);
    assert_eq!(range("bytes=0-1, 2-3", 10), None);
    assert_eq!(range("bytes=0-1,2-3", 10), None);
    assert_eq!(range("items=0-3", 10), None);
    assert_eq!(range("bytes=+0-3", 10), None);
    assert_eq!(range("bytes=a-b", 10), None);
    assert_eq!(range("", 10), None);
    assert_eq!(range("bytes=0-0", 0), None);
}

#[test]
fn if_none_match_if_range_and_opt_in_parsers_match_rfc9110() {
    let tag = "\"bn-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\"";
    assert!(if_none_match_matches(
        &headers(&[("if-none-match", tag)]),
        tag
    ));
    assert!(if_none_match_matches(
        &headers(&[("if-none-match", &format!("W/{tag}"))]),
        tag
    ));
    assert!(if_none_match_matches(
        &headers(&[("if-none-match", "*")]),
        tag
    ));
    assert!(if_none_match_matches(
        &headers(&[("if-none-match", " * ")]),
        tag
    ));
    assert!(if_none_match_matches(
        &headers(&[("if-none-match", &format!("\"a,b\", , W/{tag}, \"other\""),)]),
        tag
    ));
    assert!(if_none_match_matches(
        &headers(&[
            ("if-none-match", "\"other\""),
            ("if-none-match", &format!("W/{tag}")),
        ]),
        tag
    ));
    assert!(!if_none_match_matches(
        &headers(&[("if-none-match", &format!("w/{tag}"))]),
        tag
    ));
    assert!(!if_none_match_matches(
        &headers(&[("if-none-match", "\"*\"")]),
        tag
    ));
    assert!(!if_none_match_matches(
        &headers(&[("if-none-match", "W/*")]),
        tag
    ));
    assert!(!if_none_match_matches(
        &headers(&[("if-none-match", "*abc")]),
        tag
    ));
    assert!(!if_none_match_matches(
        &headers(&[("if-none-match", &format!("{tag}junk"))]),
        tag
    ));
    assert!(!if_none_match_matches(
        &headers(&[("if-none-match", &tag[..tag.len() - 1])]),
        tag
    ));
    assert!(!if_none_match_matches(
        &headers(&[("if-none-match", &format!("W/ {tag}"))]),
        tag
    ));

    assert!(if_range_matches(&HeaderMap::new(), Some(tag)));
    assert!(if_range_matches(&HeaderMap::new(), None));
    assert!(if_range_matches(&headers(&[("if-range", tag)]), Some(tag)));
    assert!(!if_range_matches(
        &headers(&[("if-range", &format!("W/{tag}"))]),
        Some(tag)
    ));
    assert!(!if_range_matches(
        &headers(&[("if-range", "\"bn-other\"")]),
        Some(tag)
    ));
    assert!(!if_range_matches(
        &headers(&[("if-range", "Wed, 21 Oct 2015 07:28:00 GMT")]),
        Some(tag)
    ));
    assert!(!if_range_matches(
        &headers(&[("if-range", tag), ("if-range", tag)]),
        Some(tag)
    ));
    assert!(!if_range_matches(&headers(&[("if-range", tag)]), None));

    assert!(cache_opt_in(&headers(&[("x-boundless-asset-cache", "1")])));
    assert!(cache_opt_in(&headers(&[(
        "x-boundless-asset-cache",
        " 1 "
    )])));
    assert!(!cache_opt_in(&HeaderMap::new()));
    assert!(!cache_opt_in(&headers(&[("x-boundless-asset-cache", "0")])));
    assert!(!cache_opt_in(&headers(&[
        ("x-boundless-asset-cache", "1"),
        ("x-boundless-asset-cache", "0"),
    ])));
    assert!(cache_opt_in(&headers(&[
        ("x-boundless-asset-cache", "1"),
        ("x-boundless-asset-cache", "1"),
    ])));

    let primary = cache_scope("", "u_member");
    let secondary = cache_scope("ws_child", "u_member");
    assert_eq!(primary, digest("bn-asset-v1\n\nu_member"));
    assert_eq!(secondary, digest("bn-asset-v1\nws_child\nu_member"));
    assert_ne!(primary, secondary);
}

#[tokio::test]
async fn member_download_cache_conditional_and_range_contract() {
    let env = TestSite::new("");
    let payload = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let asset_id = env.seed_asset_page(payload, "application/pdf");
    let etag = format!("\"bn-{asset_id}\"");

    for user in ["u_owner", "u_admin", "u_member"] {
        let s = env.scope(user);
        let res = download(&s, &asset_id, &HeaderMap::new(), false).unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(hdr(res.headers(), "cache-control"), "no-store");
        assert_eq!(hdr(res.headers(), "etag"), etag);
        assert_eq!(hdr(res.headers(), "accept-ranges"), "bytes");
        assert_eq!(
            hdr(res.headers(), "content-type"),
            "application/octet-stream"
        );
        assert_eq!(hdr(res.headers(), "content-disposition"), "attachment");
        assert_eq!(
            hdr(res.headers(), "content-length"),
            payload.len().to_string()
        );
        assert!(!res.headers().contains_key("vary"));
        assert!(!res.headers().contains_key("x-boundless-cache-scope"));
        assert!(!res.headers().contains_key("x-boundless-access"));
        assert_eq!(read_body(res).await, payload);

        let opt_headers = headers(&[("x-boundless-asset-cache", "1")]);
        let res = download(&s, &asset_id, &opt_headers, true).unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(
            hdr(res.headers(), "cache-control"),
            "private, no-cache, must-revalidate"
        );
        assert_eq!(
            hdr(res.headers(), "vary"),
            "Cookie, X-Boundless-Asset-Cache"
        );
        assert_eq!(
            hdr(res.headers(), "x-boundless-cache-scope"),
            digest(format!("bn-asset-v1\n\n{user}"))
        );
        assert_eq!(
            hdr(res.headers(), "x-boundless-access"),
            s.cat.epoch.to_string()
        );
        assert_eq!(hdr(res.headers(), "etag"), etag);
        assert_eq!(
            hdr(res.headers(), "content-length"),
            payload.len().to_string()
        );
        assert!(read_body(res).await.is_empty());
    }

    let s = env.scope("u_member");
    // GET and HEAD 304 (evaluated before invalid Range)
    for head in [false, true] {
        for inm in [
            etag.as_str(),
            &format!("W/{etag}"),
            "*",
            &format!("\"a,b\", W/{etag}"),
        ] {
            let h = headers(&[
                ("x-boundless-asset-cache", "1"),
                ("if-none-match", inm),
                ("range", "bytes=999999-"),
            ]);
            let res = download(&s, &asset_id, &h, head).unwrap();
            assert_eq!(res.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(hdr(res.headers(), "etag"), etag);
            assert_eq!(
                hdr(res.headers(), "cache-control"),
                "private, no-cache, must-revalidate"
            );
            assert_eq!(
                hdr(res.headers(), "vary"),
                "Cookie, X-Boundless-Asset-Cache"
            );
            assert_eq!(
                hdr(res.headers(), "x-boundless-cache-scope"),
                digest("bn-asset-v1\n\nu_member")
            );
            assert_eq!(
                hdr(res.headers(), "x-boundless-access"),
                s.cat.epoch.to_string()
            );
            assert!(!res.headers().contains_key("content-length"));
            assert!(!res.headers().contains_key("content-range"));
            assert!(read_body(res).await.is_empty());
        }
    }
    // Normal (non-opt-in) 304 keeps no-store and omits opt-in headers
    let res = download(&s, &asset_id, &headers(&[("if-none-match", &etag)]), false).unwrap();
    assert_eq!(res.status(), StatusCode::NOT_MODIFIED);
    assert_eq!(hdr(res.headers(), "cache-control"), "no-store");
    assert_eq!(hdr(res.headers(), "etag"), etag);
    assert!(!res.headers().contains_key("vary"));
    assert!(!res.headers().contains_key("x-boundless-cache-scope"));
    assert!(!res.headers().contains_key("x-boundless-access"));

    // Strong If-Range -> 206
    let res = download(
        &s,
        &asset_id,
        &headers(&[
            ("x-boundless-asset-cache", "1"),
            ("range", "bytes=4-9"),
            ("if-range", &etag),
        ]),
        false,
    )
    .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        hdr(res.headers(), "content-range"),
        format!("bytes 4-9/{}", payload.len())
    );
    assert_eq!(hdr(res.headers(), "content-length"), "6");
    assert_eq!(
        hdr(res.headers(), "cache-control"),
        "private, no-cache, must-revalidate"
    );
    assert_eq!(
        hdr(res.headers(), "x-boundless-cache-scope"),
        digest("bn-asset-v1\n\nu_member")
    );
    assert_eq!(read_body(res).await, &payload[4..=9]);

    // Weak / mismatched / HTTP-date If-Range -> fallback full 200 (even with invalid Range)
    for bad_ir in [
        format!("W/{etag}"),
        "\"bn-0000000000000000000000000000000000000000000000000000000000000000\"".into(),
        "Wed, 21 Oct 2015 07:28:00 GMT".into(),
    ] {
        let res = download(
            &s,
            &asset_id,
            &headers(&[
                ("x-boundless-asset-cache", "1"),
                ("range", "bytes=999999-"),
                ("if-range", &bad_ir),
            ]),
            false,
        )
        .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert!(!res.headers().contains_key("content-range"));
        assert_eq!(read_body(res).await, payload);
    }

    // Unsatisfiable / multi / suffix-0 Range -> 416 with no-store and no opt-in headers
    for bad_range in ["bytes=-0", "bytes=999-", "bytes=0-1, 2-3", "bytes=5-2"] {
        let res = download(
            &s,
            &asset_id,
            &headers(&[("x-boundless-asset-cache", "1"), ("range", bad_range)]),
            false,
        )
        .unwrap();
        assert_eq!(res.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(
            hdr(res.headers(), "content-range"),
            format!("bytes */{}", payload.len())
        );
        assert_eq!(hdr(res.headers(), "cache-control"), "no-store");
        assert!(!res.headers().contains_key("etag"));
        assert!(!res.headers().contains_key("vary"));
        assert!(!res.headers().contains_key("x-boundless-cache-scope"));
        assert!(!res.headers().contains_key("x-boundless-access"));
        assert!(read_body(res).await.is_empty());
    }
    // Multiple Range headers -> 416
    let res = download(
        &s,
        &asset_id,
        &headers(&[("range", "bytes=0-1"), ("range", "bytes=2-3")]),
        false,
    )
    .unwrap();
    assert_eq!(res.status(), StatusCode::RANGE_NOT_SATISFIABLE);
}

#[tokio::test]
async fn guest_public_secondary_revocation_and_missing_file_guards() {
    let env = TestSite::new("");
    let payload = b"media-bytes-for-security-checks";
    let asset_id = env.seed_asset_page(payload, "image/png");
    let etag = format!("\"bn-{asset_id}\"");
    env.add_public_link("lnk_pub");

    // Registered guest & public visitor: always no-store, no ETag/Scope/Access/Vary, no 304, If-Range -> 200
    for s in [env.scope("u_guest"), env.public_scope("lnk_pub")] {
        let h = headers(&[
            ("x-boundless-asset-cache", "1"),
            ("if-none-match", &etag),
            ("range", "bytes=0-4"),
            ("if-range", &etag),
        ]);
        let res = download(&s, &asset_id, &h, false).unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(hdr(res.headers(), "cache-control"), "no-store");
        assert_eq!(hdr(res.headers(), "content-type"), "image/png");
        assert!(!res.headers().contains_key("content-disposition"));
        assert!(!res.headers().contains_key("etag"));
        assert!(!res.headers().contains_key("vary"));
        assert!(!res.headers().contains_key("x-boundless-cache-scope"));
        assert!(!res.headers().contains_key("x-boundless-access"));
        assert!(!res.headers().contains_key("content-range"));
        assert_eq!(read_body(res).await, payload);

        // Even wildcard If-None-Match does not return 304 for guest/public
        let res = download(&s, &asset_id, &headers(&[("if-none-match", "*")]), true).unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(hdr(res.headers(), "cache-control"), "no-store");

        // Plain Range without If-Range still works as 206 with no-store
        let res = download(
            &s,
            &asset_id,
            &headers(&[("x-boundless-asset-cache", "1"), ("range", "bytes=-6")]),
            false,
        )
        .unwrap();
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(hdr(res.headers(), "cache-control"), "no-store");
        assert!(!res.headers().contains_key("etag"));
        assert!(!res.headers().contains_key("x-boundless-cache-scope"));
        assert_eq!(read_body(res).await, &payload[payload.len() - 6..]);
    }

    // Secondary workspace uses workspace_id in X-Boundless-Cache-Scope
    let secondary = TestSite::new("ws_sec_01");
    let sec_asset = secondary.seed_asset_page(payload, "image/png");
    let sec_scope = secondary.scope("u_member");
    let res = download(
        &sec_scope,
        &sec_asset,
        &headers(&[("x-boundless-asset-cache", "1")]),
        true,
    )
    .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        hdr(res.headers(), "x-boundless-cache-scope"),
        digest("bn-asset-v1\nws_sec_01\nu_member")
    );
    assert_ne!(
        hdr(res.headers(), "x-boundless-cache-scope"),
        digest("bn-asset-v1\n\nu_member")
    );

    // Post-revocation: old ETag + Range + opt-in returns 404 (checked before 304/Range)
    let before_epoch = env.scope("u_owner").cat.epoch;
    env.db
        .execute(
            "DELETE FROM acl WHERE pid='p_media' AND subject='u_member'",
            [],
        )
        .unwrap();
    bump(&env.db).unwrap();
    let err = download(
        &env.scope("u_member"),
        &asset_id,
        &headers(&[
            ("x-boundless-asset-cache", "1"),
            ("if-none-match", &etag),
            ("range", "bytes=0-3"),
            ("if-range", &etag),
        ]),
        false,
    )
    .unwrap_err();
    assert_eq!(err.0, 404);
    let owner_res = download(
        &env.scope("u_owner"),
        &asset_id,
        &headers(&[("x-boundless-asset-cache", "1")]),
        true,
    )
    .unwrap();
    assert_eq!(
        hdr(owner_res.headers(), "x-boundless-access"),
        (before_epoch + 1).to_string()
    );

    // Demoted member (now guest) immediately loses cache eligibility
    env.db
        .execute("UPDATE users SET kind='guest' WHERE id='u_admin'", [])
        .unwrap();
    bump(&env.db).unwrap();
    let demoted = download(
        &env.scope("u_admin"),
        &asset_id,
        &headers(&[("x-boundless-asset-cache", "1"), ("if-none-match", &etag)]),
        true,
    )
    .unwrap();
    assert_eq!(demoted.status(), StatusCode::OK);
    assert_eq!(hdr(demoted.headers(), "cache-control"), "no-store");
    assert!(!demoted.headers().contains_key("etag"));
    assert!(!demoted.headers().contains_key("x-boundless-cache-scope"));

    // Missing file on disk returns 404 BEFORE 304 even for owner with matching ETag
    let (_, _, disk_path) = entry(&env.site, &asset_id).unwrap();
    fs::remove_file(disk_path).unwrap();
    let missing = download(
        &env.scope("u_owner"),
        &asset_id,
        &headers(&[("x-boundless-asset-cache", "1"), ("if-none-match", &etag)]),
        false,
    )
    .unwrap_err();
    assert_eq!(missing.0, 404);
}

#[test]
fn attachment_audit_accepts_a_mounted_parent_but_rejects_links_inside_the_workspace() {
    use std::os::unix::fs::symlink;
    let temp = TestSite::new("");
    let volume = temp.root.join("volume");
    fs::create_dir(&volume).unwrap();
    let mount = temp.root.join("mounted");
    symlink(&volume, &mount).unwrap();
    let home = TestSite::in_directory(mount.join("data"), "");
    let child = TestSite::in_directory(home.root.join("workspaces/w1"), "w1");
    home.db
        .execute_batch(
            "INSERT INTO workspaces(id,name,owner,created) VALUES ('w1','Notes','u_owner',1);",
        )
        .unwrap();
    child.seed_asset_page(&[0; 2048], "image/png");
    let audit = || storage_quota::audit_storage(&home.site, &home.db, "u_owner");
    let report = audit().unwrap();
    assert_eq!(report["usedBytes"], 2048);
    assert_eq!(report["currentBytes"], 2048);
    assert_eq!(report["unverifiedBytes"], 0);
    assert_eq!(report["incompleteWorkspaces"], 0);

    // Even a link to a valid sibling database cannot be used to classify the files.
    let shadow = home.root.join("workspaces/w2");
    drop(Site::open(shadow.clone(), "w2".into(), true).unwrap());
    let database = shadow.join("team.sqlite3");
    fs::rename(&database, shadow.join("original.sqlite3")).unwrap();
    symlink(child.root.join("team.sqlite3"), &database).unwrap();
    home.db
        .execute_batch(
            "INSERT INTO workspaces(id,name,owner,created) VALUES ('w2','Shadow','u_owner',2);",
        )
        .unwrap();
    let invalid = audit().unwrap();
    assert_eq!(invalid["incompleteWorkspaces"], 1);
    assert_eq!(invalid["currentBytes"], 2048);
    symlink(&child.root, home.root.join("workspaces/w3")).unwrap();
    home.db
        .execute_batch(
            "INSERT INTO workspaces(id,name,owner,created) VALUES ('w3','Other','u_owner',3);",
        )
        .unwrap();
    assert!(audit().is_err());
}

#[test]
fn owner_totals_follow_the_registry_and_file_limit_override() {
    let env = TestSite::new("");
    let user = account(&env.db, "u_owner").unwrap();
    let child = Site::open(env.root.join("workspaces/w1"), "w1".to_owned(), true).unwrap();
    env.db
        .execute_batch(
            "INSERT INTO workspaces(id,name,owner,created) VALUES ('w1','Sample','u_owner',1);
         CREATE TABLE IF NOT EXISTS site_quotas(user_id TEXT PRIMARY KEY, storage_bytes INTEGER,
                                               file_bytes INTEGER, workspace_limit INTEGER);
         INSERT INTO site_quotas(user_id,storage_bytes,file_bytes,workspace_limit)
             VALUES ('u_owner',7,4,3);",
        )
        .unwrap();
    assert_eq!(storage_quota::file_limit(&env.site, &child).unwrap(), 4);
    single(&env.site, &env.site, &user, b"123", "text/plain").unwrap();
    single(&env.site, &child, &user, b"123", "text/plain").unwrap();
    single(&env.site, &child, &user, b"123", "text/plain").unwrap();
    let totals = storage_quota::usage_all(&env.root, &env.db).unwrap();
    assert_eq!(totals["u_owner"], (6, 0));
    assert_eq!(
        single(&env.site, &child, &user, b"12", "text/plain")
            .unwrap_err()
            .0,
        413
    );
    env.db
        .execute("DELETE FROM workspaces WHERE id='w1'", [])
        .unwrap();
    let totals = storage_quota::usage_all(&env.root, &env.db).unwrap();
    assert_eq!(totals["u_owner"], (3, 0));
    assert_eq!(
        single(&env.site, &child, &user, b"1", "text/plain")
            .unwrap_err()
            .0,
        404
    );
}
