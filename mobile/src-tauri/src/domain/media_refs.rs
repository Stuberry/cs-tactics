//! Pure enumeration of media known to the current snapshot schema.
use super::model::{MediaRef, Snapshot};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConflictingMediaMetadata;

/// Enumerate each immutable file once, rejecting inconsistent metadata for a hash.
/// Callers must first establish that the snapshot schema and all reference sources
/// are understood. An empty result alone does not establish safety for cleanup.
pub fn collect_media_refs(snapshot: &Snapshot) -> Result<BTreeMap<String, MediaRef>, ConflictingMediaMetadata> {
    let mut refs = BTreeMap::new();
    let mut add = |media: &MediaRef| -> Result<(), ConflictingMediaMetadata> {
        if let Some(previous) = refs.get(&media.hash) {
            if previous != media {
                return Err(ConflictingMediaMetadata);
            }
        } else {
            refs.insert(media.hash.clone(), media.clone());
        }
        Ok(())
    };
    for map in &snapshot.maps {
        if let Some(media) = &map.background { add(media)?; }
    }
    for location in &snapshot.locations {
        for attachment in &location.attachments { add(&attachment.media)?; }
    }
    for recipe in &snapshot.recipes {
        if let Some(Some(image)) = recipe.aim.as_ref().and_then(|aim| aim.image.as_ref()) { add(image)?; }
        for attachment in &recipe.attachments { add(&attachment.media)?; }
    }
    Ok(refs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::model::{Attachment, GameMap, Location};

    fn media() -> MediaRef {
        MediaRef { hash: "a".repeat(64), ext: "png".into(), w: 1, h: 1, bytes: 4 }
    }
    #[test]
    fn aim_reference_is_collected_independently_of_recipe_attachments() {
        let m = media();
        let mut snapshot = Snapshot::default();
        snapshot.recipes.push(serde_json::from_value(serde_json::json!({
            "id":"a","mapId":"m","title":"A","kind":"smoke","side":"T",
            "standLocationId":null,"landLocationId":null,"technique":[],
            "aim":{"coordinate":null,"image":m}, "effect":null,"text":null,"notes":null,
            "source":null,"video":null,"attachments":[],"tags":[],"status":"new","createdAt":1,"updatedAt":1
        })).unwrap());
        assert_eq!(collect_media_refs(&snapshot).unwrap().len(), 1);
    }
    #[test]
    fn deduplicates_shared_media_and_rejects_disagreement() {
        let m = media();
        let mut snapshot = Snapshot::default();
        snapshot.maps.push(GameMap { id: "m".into(), name: "map".into(), reference_id: "ref".into(), background: Some(m.clone()), reference_width: None, reference_height: None });
        snapshot.locations.push(Location { id: "l".into(), map_id: "m".into(), name: "loc".into(), coordinate: None, incomplete_coordinate: None, note: None, effect: None, suggested_technique_tag_ids: None, attachments: vec![Attachment { media: m.clone(), purpose: "stand".into(), label: None }], created_at: 0.0, updated_at: 0.0 });
        assert_eq!(collect_media_refs(&snapshot).unwrap().len(), 1);
        snapshot.locations[0].attachments[0].media.bytes += 1;
        assert_eq!(collect_media_refs(&snapshot), Err(ConflictingMediaMetadata));
    }
}
