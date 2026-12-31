use std::collections::HashSet;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use crate::domain::model::*;
use super::{AppError, projections::{self, RecipeView}, scene::{self, MapScene}};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct WorkspaceFilter {
    pub map_id: String,
    pub kinds: Vec<Kind>,
    pub sides: Vec<Side>,
    pub tag_ids: Vec<String>,
    pub group_id: Option<String>,
    pub statuses: Vec<Status>,
    pub q: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WorkspaceQueryResult {
    #[ts(type = "number")]
    pub revision: u64,
    pub map_id: String,
    pub recipes: Vec<RecipeView>,
    pub scene: MapScene,
}

/// Pure knowledge browsing: nested variants expose candidates, not execution choices.
pub fn query(snapshot: &Snapshot, revision: u64, filter: &WorkspaceFilter) -> Result<WorkspaceQueryResult, AppError> {
    let workspace = projections::library_state(snapshot, revision, Some(filter.map_id.clone()), None)?
        .workspace.ok_or_else(|| AppError::new("NOT_FOUND", "Map not found"))?;
    let candidates = if let Some(id) = &filter.group_id {
        if !workspace.groups.iter().any(|g| &g.id == id) {
            return Err(AppError::new("NOT_FOUND", "Group not found on map"));
        }
        let mut seen = HashSet::new();
        let mut recipes = HashSet::new();
        let mut pending = vec![id.as_str()];
        while let Some(group_id) = pending.pop() {
            if !seen.insert(group_id) { continue; }
            if let Some(group) = workspace.groups.iter().find(|g| g.id == group_id) {
                for member in &group.members {
                    match &member.target {
                        GroupTarget::Recipe { id } => { recipes.insert(id.clone()); }
                        GroupTarget::Group { id } => pending.push(id),
                    }
                }
            }
        }
        Some(recipes)
    } else { None };
    let q = filter.q.trim().to_lowercase();
    let include_all_locations = filter.kinds.is_empty() && filter.sides.is_empty() && filter.tag_ids.is_empty() && filter.group_id.is_none() && filter.statuses.is_empty() && q.is_empty();
    let recipes: Vec<_> = workspace.recipes.into_iter().filter(|v| {
        let r = &v.recipe;
        (filter.kinds.is_empty() || filter.kinds.contains(&r.kind)) &&
        (filter.sides.is_empty() || r.side == Side::Both || filter.sides.contains(&r.side)) &&
        filter.tag_ids.iter().all(|id| r.tags.contains(id)) &&
        (filter.statuses.is_empty() || filter.statuses.contains(&r.status)) &&
        candidates.as_ref().map_or(true, |ids| ids.contains(&r.id)) &&
        (q.is_empty() || { let effects = v.effective_effects.join(" "); [Some(r.title.as_str()), r.text.as_deref(), v.land.as_ref().map(|x| x.name.as_str()), r.notes.as_deref(), r.source.as_deref(), v.stand.as_ref().map(|x| x.name.as_str()), r.aim.as_ref().and_then(|a| a.text.as_ref().and_then(|v| v.as_deref())), r.technique_detail.as_deref(), Some(effects.as_str())]
            .into_iter().flatten().collect::<Vec<_>>().join(" ").to_lowercase().contains(&q) })
    }).collect();
    let scene = scene::build(&workspace.locations, &recipes.iter().map(|v| (&v.recipe, vec![])).collect::<Vec<_>>(), include_all_locations);
    Ok(WorkspaceQueryResult { revision, map_id: filter.map_id.clone(), recipes, scene })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn filter() -> WorkspaceFilter { WorkspaceFilter { map_id: "m".into(), kinds: vec![], sides: vec![], tag_ids: vec![], group_id: None, statuses: vec![], q: String::new() } }
    fn recipe(id: &str, side: Side, tags: &[&str]) -> Recipe {
        Recipe { id: id.into(), map_id: "m".into(), title: id.into(), kind: Kind::Smoke, side, stand_location_id: Some("a".into()), land_location_id: Some("b".into()), technique: vec![], technique_detail: Some("jump throw".into()), effects: Some(vec!["blind".into()]), aim: None, effect: None, text: None, notes: None, source: None, video: None, attachments: vec![], tags: tags.iter().map(|s| s.to_string()).collect(), status: Status::New, created_at: 0., updated_at: 0. }
    }
    fn snapshot() -> Snapshot {
        let location = |id: &str| Location { id: id.into(), map_id: "m".into(), name: id.into(), coordinate: Some(Coordinate { x: 0.5, y: 0.5 }), incomplete_coordinate: None, note: None, effect: None, attachments: vec![], suggested_technique_tag_ids: None, created_at: 0., updated_at: 0. };
        Snapshot { maps: vec![GameMap { id: "m".into(), name: "Map".into(), reference_id: "ref".into(), background: None, reference_width: None, reference_height: None }], locations: vec![location("a"), location("b"), location("unused")], recipes: vec![recipe("one", Side::Both, &["x", "y"]), recipe("two", Side::CT, &["x"])], ..Snapshot::default() }
    }
    #[test]
    fn empty_filter_keeps_independent_locations_without_merging_coordinates() {
        let result = query(&snapshot(), 3, &filter()).unwrap();
        assert_eq!(result.recipes.len(), 2);
        assert_eq!(result.scene.nodes.len(), 3);
        assert_eq!(result.scene.traces.len(), 2);
    }
    #[test]
    fn combines_both_side_all_tags_and_new_search_fields() {
        let mut f = filter(); f.sides = vec![Side::T]; f.tag_ids = vec!["x".into(), "y".into()]; f.q = "  JUMP THROW  ".into();
        let result = query(&snapshot(), 3, &f).unwrap();
        assert_eq!(result.recipes.iter().map(|v| v.recipe.id.as_str()).collect::<Vec<_>>(), vec!["one"]);
        assert_eq!(result.scene.nodes.len(), 2);
        f.q = "blind".into(); assert_eq!(query(&snapshot(), 3, &f).unwrap().recipes.len(), 1);
    }
    #[test]
    fn nested_group_browses_all_variant_candidates() {
        let mut s = snapshot();
        let group = |id: &str, kind, members| Group { id: id.into(), map_id: "m".into(), kind, name: id.into(), side: Side::Both, brief: None, members, tags: vec![], created_at: 0., updated_at: 0. };
        let member = |target| GroupMember { target, order: 0., label: None, note: None };
        s.groups = vec![group("root", GroupKind::Combo, vec![member(GroupTarget::Group { id: "variants".into() })]), group("variants", GroupKind::Variant, vec![member(GroupTarget::Recipe { id: "one".into() }), member(GroupTarget::Recipe { id: "two".into() })])];
        let mut f = filter(); f.group_id = Some("root".into());
        assert_eq!(query(&s, 0, &f).unwrap().recipes.len(), 2);
        f.group_id = Some("missing".into()); assert!(query(&s, 0, &f).is_err());
    }
}
