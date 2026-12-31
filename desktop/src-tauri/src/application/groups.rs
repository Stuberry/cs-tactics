use std::collections::{HashMap, HashSet};
use serde::Serialize;
use ts_rs::TS;
use crate::domain::model::*;
use super::{AppError, dto::GroupSelection};

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GroupOccurrence {
    pub path: Vec<u32>,
    pub target: GroupTarget,
    pub label: Option<String>,
    pub note: Option<String>,
}
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum GroupIncompleteReason { ChoiceRequired, EmptyGroup }
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GroupIncomplete { pub path: Vec<u32>, pub reason: GroupIncompleteReason }
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GroupView {
    #[ts(type = "number")]
    pub revision: u64,
    pub knowledge: Vec<GroupOccurrence>,
    pub plan: Vec<GroupOccurrence>,
    pub incomplete: Vec<GroupIncomplete>,
    pub knowledge_scene: super::scene::MapScene,
    pub plan_scene: super::scene::MapScene,
}

// These limits apply to the combined knowledge and plan projections, including
// pending nodes. Path segments and copied text bound memory even for deep paths
// or large labels; a limit error never returns a partial view.
const MAX_OCCURRENCES: usize = 4_000;
const MAX_PATH_SEGMENTS: usize = 1_000_000;
const MAX_TEXT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Default)]
struct Budget { occurrences: usize, path_segments: usize, text_bytes: usize, scene_items: usize }
impl Budget {
    fn extra(&mut self, path_len: usize, text_bytes: usize, scene_items: usize) -> Result<(), AppError> {
        let too_large = || AppError::new("GROUP_VIEW_TOO_LARGE", "组视图结果太大，请查看子组或缩小方案。");
        let paths = self.path_segments.checked_add(path_len).ok_or_else(too_large)?;
        let text = self.text_bytes.checked_add(text_bytes).ok_or_else(too_large)?;
        let items = self.scene_items.checked_add(scene_items).ok_or_else(too_large)?;
        if paths > MAX_PATH_SEGMENTS || text > MAX_TEXT_BYTES || items > MAX_OCCURRENCES * 4 { return Err(too_large()); }
        self.path_segments = paths; self.text_bytes = text; self.scene_items = items;
        Ok(())
    }
    fn reserve(&mut self, path_len: usize, target: &GroupTarget, label: Option<&str>, note: Option<&str>) -> Result<(), AppError> {
        let id = match target { GroupTarget::Group { id } | GroupTarget::Recipe { id } => id };
        let too_large = || AppError::new("GROUP_VIEW_TOO_LARGE", "组视图结果太大，请查看子组或缩小方案。");
        let occurrences = self.occurrences.checked_add(1).ok_or_else(too_large)?;
        let path_segments = self.path_segments.checked_add(path_len).ok_or_else(too_large)?;
        let text_bytes = self.text_bytes.checked_add(id.len())
            .and_then(|v| v.checked_add(label.map_or(0, str::len)))
            .and_then(|v| v.checked_add(note.map_or(0, str::len))).ok_or_else(too_large)?;
        if occurrences > MAX_OCCURRENCES || path_segments > MAX_PATH_SEGMENTS || text_bytes > MAX_TEXT_BYTES { return Err(too_large()); }
        self.occurrences = occurrences; self.path_segments = path_segments; self.text_bytes = text_bytes;
        Ok(())
    }
}

// Paths address original member positions, independent of display sorting.
pub fn view(snapshot: &Snapshot, revision: u64, root: &str, selections: &[GroupSelection]) -> Result<GroupView, AppError> {
    let groups: HashMap<&str, &Group> = snapshot.groups.iter().map(|g| (g.id.as_str(), g)).collect();
    if !groups.contains_key(root) { return Err(AppError::new("NOT_FOUND", "Group not found")); }
    let mut choices = HashMap::new();
    for s in selections {
        if choices.insert(s.path.as_slice(), s.member_index).is_some() {
            return Err(AppError::new("INVALID_INPUT", "Duplicate selection path"));
        }
    }
    let root_occurrence = GroupOccurrence { path: vec![], target: GroupTarget::Group { id: root.into() }, label: None, note: None };
    let mut knowledge = Vec::new();
    let mut plan = Vec::new();
    let mut incomplete = Vec::new();
    let mut used = HashSet::new();
    let mut budget = Budget::default();
    fn walk<'a>(root: GroupOccurrence, groups: &HashMap<&str, &Group>, choices: &HashMap<&'a [u32], u32>, used: &mut HashSet<&'a [u32]>, result: &mut Vec<GroupOccurrence>, incomplete: &mut Vec<GroupIncomplete>, planning: bool, budget: &mut Budget) -> Result<(), AppError> {
        budget.reserve(root.path.len(), &root.target, root.label.as_deref(), root.note.as_deref())?;
        let mut stack = vec![root];
        while let Some(node) = stack.pop() {
            let group = match &node.target { GroupTarget::Group { id } => Some(*groups.get(id.as_str()).ok_or_else(|| AppError::new("NOT_FOUND", "Group not found"))?), _ => None };
            let Some(group) = group else { result.push(node); continue; };
            if planning && group.members.is_empty() {
                budget.extra(node.path.len(), 0, 0)?;
                incomplete.push(GroupIncomplete { path: node.path.clone(), reason: GroupIncompleteReason::EmptyGroup });
                result.push(node); continue;
            }
            let selected = if planning && group.kind == GroupKind::Variant {
                match choices.get_key_value(node.path.as_slice()) {
                    Some((path, index)) if (*index as usize) < group.members.len() => { used.insert(*path); Some(*index) }
                    Some(_) => return Err(AppError::new("INVALID_INPUT", "Selection index out of range")),
                    None => { budget.extra(node.path.len(), 0, 0)?; incomplete.push(GroupIncomplete { path: node.path.clone(), reason: GroupIncompleteReason::ChoiceRequired }); result.push(node); continue; }
                }
            } else { None };
            // Reject wide expansions before allocating a sorting vector or cloning paths.
            let child_count = if selected.is_some() { 1 } else { group.members.len() };
            if child_count > MAX_OCCURRENCES.saturating_sub(budget.occurrences) {
                return Err(AppError::new("GROUP_VIEW_TOO_LARGE", "组视图结果太大，请查看子组或缩小方案。"));
            }
            let mut members: Vec<_> = group.members.iter().enumerate().filter(|(i, _)| selected.map_or(true, |s| *i == s as usize)).collect();
            members.sort_by(|(_, a), (_, b)| a.order.partial_cmp(&b.order).expect("validated finite order"));
            for (index, member) in members.into_iter().rev() {
                let index = u32::try_from(index).map_err(|_| AppError::new("INVALID_INPUT", "Too many members"))?;
                let path_len = node.path.len().checked_add(1).ok_or_else(|| AppError::new("GROUP_VIEW_TOO_LARGE", "组视图结果太大，请查看子组或缩小方案。"))?;
                budget.reserve(path_len, &member.target, member.label.as_deref(), member.note.as_deref())?;
                let mut path = node.path.clone(); path.push(index);
                stack.push(GroupOccurrence { path, target: member.target.clone(), label: member.label.clone(), note: member.note.clone() });
            }
            result.push(node);
        }
        Ok(())
    }
    walk(root_occurrence.clone(), &groups, &choices, &mut used, &mut knowledge, &mut incomplete, false, &mut budget)?;
    walk(root_occurrence, &groups, &choices, &mut used, &mut plan, &mut incomplete, true, &mut budget)?;
    if used.len() != choices.len() { return Err(AppError::new("INVALID_INPUT", "Selection is not a reachable variant")); }
    let map_id = &groups[root].map_id;
    charge_scenes(snapshot, map_id, [&knowledge, &plan], &mut budget)?;
    let knowledge_scene = super::scene::group_scene(snapshot, map_id, &knowledge);
    let plan_scene = super::scene::group_scene(snapshot, map_id, &plan);
    Ok(GroupView { revision, knowledge, plan, incomplete, knowledge_scene, plan_scene })
}

// Charge both complete scene outputs before either scene is constructed. All
// references here borrow source data, so oversized text is never cloned first.
fn charge_scenes(snapshot: &Snapshot, map_id: &str, views: [&Vec<GroupOccurrence>; 2], budget: &mut Budget) -> Result<(), AppError> {
    let recipes: HashMap<&str, &Recipe> = snapshot.recipes.iter().map(|r| (r.id.as_str(), r)).collect();
    for occurrences in views {
        let mut referenced = HashSet::new();
        for occurrence in occurrences {
            let GroupTarget::Recipe { id } = &occurrence.target else { continue; };
            let Some(recipe) = recipes.get(id.as_str()) else { continue; };
            let mut text = recipe.id.len().checked_add(recipe.title.len()).ok_or_else(|| AppError::new("GROUP_VIEW_TOO_LARGE", "组视图结果太大，请查看子组或缩小方案。"))?;
            for endpoint in [&recipe.stand_location_id, &recipe.land_location_id] {
                if let Some(id) = endpoint { referenced.insert(id.as_str()); text = text.checked_add(id.len()).ok_or_else(|| AppError::new("GROUP_VIEW_TOO_LARGE", "组视图结果太大，请查看子组或缩小方案。"))?; }
            }
            budget.extra(occurrence.path.len(), text, 1)?;
            if recipe.aim.as_ref().and_then(|aim| aim.coordinate.as_ref()).is_some() {
                let text = recipe.id.len().checked_add(recipe.title.len()).ok_or_else(|| AppError::new("GROUP_VIEW_TOO_LARGE", "组视图结果太大，请查看子组或缩小方案。"))?;
                budget.extra(0, text, 1)?;
            }
        }
        for location in snapshot.locations.iter().filter(|l| l.map_id == map_id && l.coordinate.is_some() && referenced.contains(l.id.as_str())) {
            let text = location.id.len().checked_add(location.name.len()).ok_or_else(|| AppError::new("GROUP_VIEW_TOO_LARGE", "组视图结果太大，请查看子组或缩小方案。"))?;
            budget.extra(0, text, 1)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(id: &str, group: bool, order: f64) -> GroupMember {
        GroupMember { target: if group { GroupTarget::Group { id: id.into() } } else { GroupTarget::Recipe { id: id.into() } }, order, label: None, note: None }
    }
    fn group(id: &str, kind: GroupKind, members: Vec<GroupMember>) -> Group {
        Group { id: id.into(), map_id: "m".into(), kind, name: id.into(), side: Side::Both, brief: None, members, tags: vec![], created_at: 0.0, updated_at: 0.0 }
    }
    fn snapshot(groups: Vec<Group>) -> Snapshot { Snapshot { groups, ..Snapshot::default() } }
    fn choice(path: &[u32], member_index: u32) -> GroupSelection { GroupSelection { path: path.to_vec(), member_index } }

    #[test]
    fn repeated_occurrences_keep_stable_order_and_independent_choices() {
        let s = snapshot(vec![group("root", GroupKind::Combo, vec![member("v", true, 1.0), member("v", true, 1.0)]), group("v", GroupKind::Variant, vec![member("a", false, 1.0), member("b", false, 1.0)])]);
        let v = view(&s, 2, "root", &[choice(&[0], 1), choice(&[1], 0)]).unwrap();
        assert_eq!(v.knowledge.iter().map(|n| n.path.clone()).collect::<Vec<_>>(), vec![vec![], vec![0], vec![0, 0], vec![0, 1], vec![1], vec![1, 0], vec![1, 1]]);
        assert_eq!(v.plan.iter().map(|n| n.path.clone()).collect::<Vec<_>>(), vec![vec![], vec![0], vec![0, 1], vec![1], vec![1, 0]]);
        let partial = view(&s, 2, "root", &[choice(&[0], 1)]).unwrap();
        assert_eq!(partial.incomplete.len(), 1);
        assert_eq!(partial.incomplete[0].path, vec![1]);
        assert_eq!(view(&s, 2, "root", &[choice(&[0], 0), choice(&[0], 1)]).unwrap_err().code, "INVALID_INPUT");
        assert_eq!(view(&s, 2, "root", &[choice(&[4], 0)]).unwrap_err().code, "INVALID_INPUT");
        assert_eq!(view(&s, 2, "root", &[choice(&[0], 2)]).unwrap_err().code, "INVALID_INPUT");
    }
    #[test]
    fn deep_chain_and_cycle_fail_bounded_without_mutation() {
        let mut groups = Vec::new();
        for i in 0..10_000 { groups.push(group(&i.to_string(), GroupKind::Combo, if i == 9_999 { vec![] } else { vec![member(&(i + 1).to_string(), true, 0.0)] })); }
        let s = snapshot(groups); let before = s.clone();
        assert_eq!(view(&s, 1, "0", &[]).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
        assert_eq!(s, before);
        let cycle = snapshot(vec![group("x", GroupKind::Combo, vec![member("x", true, 0.0)])]);
        assert_eq!(view(&cycle, 1, "x", &[]).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
    }
    #[test]
    fn shared_dag_and_wide_group_exceed_budget_without_truncation() {
        let mut groups = Vec::new();
        for i in 0..15 { groups.push(group(&i.to_string(), GroupKind::Combo, if i == 14 { vec![] } else { vec![member(&(i + 1).to_string(), true, 0.0), member(&(i + 1).to_string(), true, 1.0)] })); }
        let s = snapshot(groups); let before = s.clone();
        assert_eq!(view(&s, 1, "0", &[]).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
        assert_eq!(s, before);
        let wide = snapshot(vec![group("w", GroupKind::Combo, (0..MAX_OCCURRENCES).map(|_| member("r", false, 0.0)).collect())]);
        assert_eq!(view(&wide, 1, "w", &[]).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
    }
    #[test]
    fn path_and_text_budgets_are_checked_independently() {
        let target = GroupTarget::Recipe { id: "r".into() };
        let mut budget = Budget::default();
        budget.reserve(MAX_PATH_SEGMENTS, &target, None, None).unwrap();
        assert_eq!(budget.reserve(1, &target, None, None).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
        let mut budget = Budget::default();
        assert_eq!(budget.reserve(0, &target, Some(&"x".repeat(MAX_TEXT_BYTES)), None).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
    }
    fn recipe(title: &str, endpoint: Option<&str>, aim: bool) -> Recipe {
        serde_json::from_value(serde_json::json!({"id":"r","mapId":"m","title":title,"kind":"smoke","side":"T","standLocationId":endpoint,"landLocationId":null,"technique":[],"aim":if aim { serde_json::json!({"coordinate":{"x":0.2,"y":0.3}}) } else { serde_json::Value::Null },"effect":null,"text":null,"notes":null,"source":null,"video":null,"attachments":[],"tags":[],"status":"new","createdAt":1,"updatedAt":1})).unwrap()
    }
    fn recipe_snapshot(recipe: Recipe, count: usize) -> Snapshot {
        let mut s = snapshot(vec![group("root", GroupKind::Combo, (0..count).map(|_| member("r", false, 0.0)).collect())]);
        s.recipes.push(recipe); s
    }
    #[test]
    fn scene_text_expansion_is_charged_before_projection() {
        let s = recipe_snapshot(recipe(&"x".repeat(1024 * 1024), None, false), 5);
        let before = s.clone();
        assert_eq!(view(&s, 1, "root", &[]).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
        assert_eq!(s, before);
        // Traces alone fit; complete aim markers add a second title per occurrence.
        let s = recipe_snapshot(recipe(&"x".repeat(1_200_000), None, true), 2);
        assert_eq!(view(&s, 1, "root", &[]).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
        let endpoint = "e".repeat(1_200_000);
        let s = recipe_snapshot(recipe("small", Some(&endpoint), false), 4);
        assert_eq!(view(&s, 1, "root", &[]).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
        let mut s = recipe_snapshot(recipe("small", Some("loc"), false), 1);
        s.locations.push(serde_json::from_value(serde_json::json!({"id":"loc","mapId":"m","name":"n".repeat(5 * 1024 * 1024),"coordinate":{"x":0.2,"y":0.3},"note":null,"effect":null,"attachments":[],"createdAt":1,"updatedAt":1})).unwrap());
        assert_eq!(view(&s, 1, "root", &[]).unwrap_err().code, "GROUP_VIEW_TOO_LARGE");
    }

}
