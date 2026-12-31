//! Candidate pure diagnostics for legacy v5 direct group membership.
//! No filesystem access; this module is not integrated with the application.
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, PartialEq, Eq)]
pub struct Diagnostic {
    pub code: &'static str,
    pub paths: Vec<String>,
    pub message: String,
}

/// Compare the two stored representations without repairing either.
/// Callers must separately validate entity IDs, references, maps, cycles and schema.
/// Malformed direct relationship fields are blocking diagnostics here as well.
pub fn diagnose_group_membership(lineups: &[Value], groups: &[Value]) -> Vec<Diagnostic> {
    let mut out = Vec::new();
    let mut claims: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
    let mut items: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
    for (li, lineup) in lineups.iter().enumerate() {
        let Some(id) = lineup.get("id").and_then(Value::as_str) else {
            out.push(diag("invalid_lineup_id", format!("lineups[{li}].id"))); continue;
        };
        let path = format!("lineups[{li}].groupIds");
        let Some(ids) = lineup.get("groupIds").and_then(Value::as_array) else {
            out.push(diag("invalid_group_ids", path)); continue;
        };
        for (i, gid) in ids.iter().enumerate() {
            let p = format!("{path}[{i}]");
            match gid.as_str() {
                Some(gid) => claims.entry((id.to_owned(), gid.to_owned())).or_default().push(p),
                None => out.push(diag("invalid_group_id", p)),
            }
        }
    }
    for (gi, group) in groups.iter().enumerate() {
        let Some(gid) = group.get("id").and_then(Value::as_str) else {
            out.push(diag("invalid_group_id", format!("groups[{gi}].id"))); continue;
        };
        let path = format!("groups[{gi}].items");
        let Some(members) = group.get("items").and_then(Value::as_array) else {
            out.push(diag("invalid_group_items", path)); continue;
        };
        for (i, member) in members.iter().enumerate() {
            let p = format!("{path}[{i}]");
            let lineup = member.get("lineupId").filter(|v| !v.is_null());
            let subgroup = member.get("groupId").filter(|v| !v.is_null());
            match (lineup, subgroup) {
                (Some(Value::String(id)), None) => items.entry((id.clone(), gid.to_owned())).or_default().push(format!("{p}.lineupId")),
                (None, Some(Value::String(_))) => (), // nested groups are not direct recipe membership
                _ => out.push(diag("invalid_group_target", p)),
            }
        }
    }
    let keys: BTreeSet<_> = claims.keys().chain(items.keys()).cloned().collect();
    for key in keys {
        let a = claims.get(&key).map(Vec::as_slice).unwrap_or(&[]);
        let b = items.get(&key).map(Vec::as_slice).unwrap_or(&[]);
        if a.len() != 1 || b.len() != 1 {
            let mut paths = a.to_vec(); paths.extend_from_slice(b);
            out.push(Diagnostic { code: "membership_conflict", paths,
                message: format!("lineup {:?}, group {:?}: groupIds={}, items={}", key.0, key.1, a.len(), b.len()) });
        }
    }
    out
}

fn diag(code: &'static str, path: String) -> Diagnostic {
    Diagnostic { code, paths: vec![path], message: "Invalid or missing relationship field".into() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn matching_direct_and_nested_members_do_not_conflict() {
        let l = vec![json!({"id":"l", "groupIds":["g"]})];
        let g = vec![json!({"id":"g", "items":[{"lineupId":"l"},{"groupId":"child"}]})];
        assert!(diagnose_group_membership(&l, &g).is_empty());
    }
    #[test]
    fn duplicates_and_one_sided_are_reported_with_paths() {
        let l = vec![json!({"id":"l", "groupIds":["g","g","other"]})];
        let g = vec![json!({"id":"g", "items":[{"lineupId":"l"}]})];
        let d = diagnose_group_membership(&l, &g);
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].paths, vec!["lineups[0].groupIds[0]", "lineups[0].groupIds[1]", "groups[0].items[0].lineupId"]);
        assert_eq!(d[1].paths, vec!["lineups[0].groupIds[2]"]);
    }
    #[test]
    fn null_both_and_missing_targets_are_not_reinterpreted() {
        let g = vec![json!({"id":"g", "items":[{"lineupId":null},{"lineupId":"l","groupId":"h"},{}]})];
        assert_eq!(diagnose_group_membership(&[], &g).iter().filter(|x| x.code == "invalid_group_target").count(), 3);
    }
}
