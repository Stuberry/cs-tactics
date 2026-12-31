use std::collections::HashMap;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use crate::domain::model::*;
use super::groups::GroupOccurrence;

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum MapSceneRole { Stand, Land }
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MapSceneNode { pub location_id: String, pub name: String, pub coordinate: Coordinate, pub roles: Vec<MapSceneRole> }
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MapSceneTrace {
    pub path: Vec<u32>, pub recipe_id: String, pub title: String,
    pub stand_location_id: Option<String>, pub land_location_id: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AimMarker { pub recipe_id: String, pub title: String, pub coordinate: Coordinate }
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct MapScene { pub nodes: Vec<MapSceneNode>, pub traces: Vec<MapSceneTrace>, pub aims: Vec<AimMarker> }

pub fn build(locations: &[Location], recipes: &[(&Recipe, Vec<u32>)], include_all: bool) -> MapScene {
    let borrowed: Vec<_> = recipes.iter().map(|(recipe, path)| (*recipe, path.as_slice())).collect();
    build_borrowed(locations.iter(), &borrowed, include_all)
}

fn build_borrowed<'a>(locations: impl Iterator<Item = &'a Location>, recipes: &[(&Recipe, &[u32])], include_all: bool) -> MapScene {
    let mut roles: HashMap<&str, Vec<MapSceneRole>> = HashMap::new();
    let mut traces = Vec::new();
    for (r, path) in recipes {
        for (id, role) in [(r.stand_location_id.as_deref(), MapSceneRole::Stand), (r.land_location_id.as_deref(), MapSceneRole::Land)] {
            if let Some(id) = id { let list = roles.entry(id).or_default(); if !list.contains(&role) { list.push(role); } }
        }
        traces.push(MapSceneTrace { path: path.to_vec(), recipe_id: r.id.clone(), title: r.title.clone(), stand_location_id: r.stand_location_id.clone(), land_location_id: r.land_location_id.clone() });
    }
    let nodes = locations.filter_map(|l| {
        let coordinate = l.coordinate.clone()?;
        if !include_all && !roles.contains_key(l.id.as_str()) { return None; }
        Some(MapSceneNode { location_id: l.id.clone(), name: l.name.clone(), coordinate, roles: roles.get(l.id.as_str()).cloned().unwrap_or_default() })
    }).collect();
    // Validation guarantees the complete representation is authoritative.
    let aims = recipes.iter().filter_map(|(r, _)| Some(AimMarker {
        recipe_id: r.id.clone(), title: r.title.clone(), coordinate: r.aim.as_ref()?.coordinate.clone()?,
    })).collect();
    MapScene { nodes, traces, aims }
}
pub fn group_scene(snapshot: &Snapshot, map_id: &str, occurrences: &[GroupOccurrence]) -> MapScene {
    let by_id: HashMap<_, _> = snapshot.recipes.iter().map(|r| (r.id.as_str(), r)).collect();
    let recipes: Vec<_> = occurrences.iter().filter_map(|o| match &o.target {
        GroupTarget::Recipe { id } => by_id.get(id.as_str()).map(|r| (*r, o.path.as_slice())), _ => None,
    }).collect();
    build_borrowed(snapshot.locations.iter().filter(|l| l.map_id == map_id), &recipes, false)
}

#[cfg(test)]
mod aim_marker_tests {
    use super::*;
    fn recipe(aim: serde_json::Value) -> Recipe {
        serde_json::from_value(serde_json::json!({"id":"a","mapId":"m","title":"A","kind":"smoke","side":"T","standLocationId":null,"landLocationId":null,"technique":[],"aim":aim,"effect":null,"text":null,"notes":null,"source":null,"video":null,"attachments":[],"tags":[],"status":"new","createdAt":1,"updatedAt":1})).unwrap()
    }
    #[test]
    fn only_complete_aim_is_projected() {
        let partial = recipe(serde_json::json!({"coordinate":null,"incompleteCoordinate":{"x":0.2}}));
        let full = recipe(serde_json::json!({"coordinate":{"x":0.2,"y":0.3}}));
        assert!(build(&[], &[(&partial, vec![])], true).aims.is_empty());
        assert_eq!(build(&[], &[(&full, vec![])], true).aims.len(), 1);
    }
}

#[cfg(test)]
mod location_partial_marker_tests {
    use super::*;
    #[test]
    fn partial_location_does_not_become_a_marker() {
        let l: Location = serde_json::from_value(serde_json::json!({"id":"l","mapId":"m","name":"L","coordinate":null,"incompleteCoordinate":{"x":0.2},"note":null,"effect":null,"attachments":[],"createdAt":1,"updatedAt":1})).unwrap();
        assert!(build(&[l], &[], true).nodes.is_empty());
    }
}
