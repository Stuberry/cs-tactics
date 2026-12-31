use super::model::*;
use super::DomainError;
use std::collections::{HashMap, HashSet};
fn error(code: &str, message: &str) -> DomainError {
    DomainError::new(code, message)
}
pub(crate) fn unique<'a>(ids: impl Iterator<Item = &'a String>) -> Result<(), DomainError> {
    let mut seen = HashSet::new();
    for id in ids {
        if id.trim().is_empty() {
            return Err(error("INVALID_INPUT", "Empty ID"));
        }
        if !seen.insert(id) {
            return Err(error("DUPLICATE_ID", "Duplicate ID"));
        }
    }
    Ok(())
}
pub(crate) fn coordinate(c: &Coordinate) -> Result<(), DomainError> {
    if !c.x.is_finite()
        || !c.y.is_finite()
        || !(0.0..=1.0).contains(&c.x)
        || !(0.0..=1.0).contains(&c.y)
    {
        return Err(error("INVALID_INPUT", "Invalid coordinate"));
    }
    Ok(())
}
fn position(complete: &Option<Coordinate>, incomplete: &Option<IncompleteCoordinate>) -> Result<(), DomainError> {
    if let Some(c) = complete { coordinate(c)?; }
    if let Some(axes) = incomplete {
        if complete.is_some() || (axes.x.flatten().is_some() && axes.y.flatten().is_some()) {
            return Err(error("INVALID_INPUT", "Coordinates must have one representation"));
        }
        for n in [axes.x.flatten(), axes.y.flatten()].into_iter().flatten() {
            if !n.is_finite() || !(0.0..=1.0).contains(&n) { return Err(error("INVALID_INPUT", "Invalid coordinate axis")); }
        }
    }
    Ok(())
}
fn media(m: &MediaRef) -> Result<(), DomainError> {
    if m.hash.trim().is_empty()
        || m.ext.trim().is_empty()
        || [m.w, m.h, m.bytes]
            .iter()
            .any(|x| *x > 9_007_199_254_740_991)
    {
        return Err(error("INVALID_INPUT", "Invalid media"));
    }
    Ok(())
}
pub(crate) fn attachments(a: &[Attachment]) -> Result<(), DomainError> {
    for item in a {
        media(&item.media)?;
        if item.purpose.trim().is_empty() {
            return Err(error("INVALID_INPUT", "Empty attachment purpose"));
        }
    }
    Ok(())
}
fn finite(values: &[f64]) -> Result<(), DomainError> {
    if values.iter().any(|v| !v.is_finite()) {
        return Err(error("INVALID_INPUT", "Non-finite number"));
    }
    Ok(())
}
fn timestamp(values: &[f64]) -> Result<(), DomainError> {
    finite(values)?;
    if values.iter().any(|v| *v < 0.0) {
        return Err(error("INVALID_INPUT", "Negative timestamp"));
    }
    Ok(())
}
pub fn validate_snapshot(s: &Snapshot) -> Result<(), DomainError> {
    if s.schema_version != 1 {
        return Err(error("INVALID_INPUT", "Unsupported schema"));
    }
    unique(s.maps.iter().map(|x| &x.id))?;
    unique(s.locations.iter().map(|x| &x.id))?;
    unique(s.recipes.iter().map(|x| &x.id))?;
    unique(s.groups.iter().map(|x| &x.id))?;
    unique(s.tags.iter().map(|x| &x.id))?;
    let maps: HashMap<_, _> = s.maps.iter().map(|x| (x.id.as_str(), x)).collect();
    let locations: HashMap<_, _> = s.locations.iter().map(|x| (x.id.as_str(), x)).collect();
    let recipes: HashMap<_, _> = s.recipes.iter().map(|x| (x.id.as_str(), x)).collect();
    let groups: HashMap<_, _> = s.groups.iter().map(|x| (x.id.as_str(), x)).collect();
    let tags: HashSet<_> = s.tags.iter().map(|x| x.id.as_str()).collect();
    for tag in &s.tags {
        if let Some(Some(order)) = tag.order { finite(&[order])?; }
    }
    for m in &s.maps {
        if m.reference_id.trim().is_empty() {
            return Err(error("INVALID_INPUT", "Empty reference ID"));
        }
        for dimension in [&m.reference_width, &m.reference_height].into_iter().flatten().flatten() {
            // Preserve finite legacy values even when unusable as a reference size.
            // Consumers must diagnose non-positive dimensions rather than infer pixels.
            if !dimension.is_finite() {
                return Err(error("INVALID_INPUT", "Invalid map reference dimension"));
            }
        }
        if let Some(b) = &m.background {
            media(b)?
        }
    }

    for l in &s.locations {
        if !maps.contains_key(l.map_id.as_str()) {
            return Err(error("NOT_FOUND", "Map not found"));
        }
        if let Some(ids) = &l.suggested_technique_tag_ids {
            for id in ids {
                if !s.tags.iter().any(|tag| tag.id == *id && tag.dimension == TagDimension::Technique) {
                    return Err(error("NOT_FOUND", "Technique tag not found"));
                }
            }
        }
        position(&l.coordinate, &l.incomplete_coordinate)?;
        timestamp(&[l.created_at, l.updated_at])?;
        attachments(&l.attachments)?
    }
    for r in &s.recipes {
        if !maps.contains_key(r.map_id.as_str()) {
            return Err(error("NOT_FOUND", "Map not found"));
        }

        for id in [&r.stand_location_id, &r.land_location_id]
            .into_iter()
            .flatten()
        {
            let l = locations
                .get(id.as_str())
                .ok_or_else(|| error("NOT_FOUND", "Location not found"))?;
            if l.map_id != r.map_id {
                return Err(error("CROSS_MAP", "Location belongs to another map"));
            }
        }
        if let Some(a) = &r.aim {
            position(&a.coordinate, &a.incomplete_coordinate)?;
            if let Some(Some(image)) = &a.image { media(image)?; }
        }
        if let Some(v) = &r.video {
            if !["url", "local"].contains(&v.kind.as_str()) {
                return Err(error("INVALID_INPUT", "Invalid video"));
            }
            for n in [v.start, v.end].into_iter().flatten() {
                finite(&[n])?
            }
        }
        attachments(&r.attachments)?;
        timestamp(&[r.created_at, r.updated_at])?;
        for id in &r.tags {
            if !tags.contains(id.as_str()) {
                return Err(error("NOT_FOUND", "Tag not found"));
            }
        }
    }
    for g in &s.groups {
        if !maps.contains_key(g.map_id.as_str()) {
            return Err(error("NOT_FOUND", "Map not found"));
        }
        timestamp(&[g.created_at, g.updated_at])?;
        for id in &g.tags {
            if !tags.contains(id.as_str()) {
                return Err(error("NOT_FOUND", "Tag not found"));
            }
        }
        for m in &g.members {
            finite(&[m.order])?;
            let map = match &m.target {
                GroupTarget::Recipe { id } => {
                    &recipes
                        .get(id.as_str())
                        .ok_or_else(|| error("NOT_FOUND", "Recipe not found"))?
                        .map_id
                }
                GroupTarget::Group { id } => {
                    &groups
                        .get(id.as_str())
                        .ok_or_else(|| error("NOT_FOUND", "Group not found"))?
                        .map_id
                }
            };
            if *map != g.map_id {
                return Err(error("CROSS_MAP", "Member belongs to another map"));
            }
        }
    }
    // An iterative topological pass avoids stack exhaustion on deep valid groups.
    let mut indegree: HashMap<&str, usize> = groups.keys().map(|id| (*id, 0)).collect();
    for group in groups.values() { for member in &group.members {
        if let GroupTarget::Group { id } = &member.target {
            *indegree.get_mut(id.as_str()).ok_or_else(|| error("NOT_FOUND", "Group not found"))? += 1;
        }
    }}
    let mut pending: Vec<&str> = indegree.iter().filter_map(|(id, n)| if *n == 0 { Some(*id) } else { None }).collect();
    let mut visited=0usize;
    while let Some(id)=pending.pop() {
        visited+=1;
        if let Some(group)=groups.get(id) { for member in &group.members {
            if let GroupTarget::Group { id } = &member.target {
                let degree=indegree.get_mut(id.as_str()).ok_or_else(|| error("NOT_FOUND", "Group not found"))?;
                *degree-=1;
                if *degree==0 {pending.push(id.as_str());}
            }
        }}
    }
    if visited!=groups.len() {return Err(error("CYCLE", "Group cycle"));}
    Ok(())
}

#[cfg(test)]
mod aim_coordinate_tests {
    use super::*;
    fn snapshot(aim: serde_json::Value) -> Snapshot {
        serde_json::from_value(serde_json::json!({
            "schemaVersion": 1,
            "maps": [{"id":"m","name":"Map","referenceId":"r","background":null}],
            "locations": [], "groups": [], "tags": [],
            "recipes": [{"id":"a","mapId":"m","title":"A","kind":"smoke","side":"T",
                "standLocationId":null,"landLocationId":null,"technique":[],"aim":aim,
                "effect":null,"text":null,"notes":null,"source":null,"video":null,
                "attachments":[],"tags":[],"status":"new","createdAt":1,"updatedAt":1}]
        })).unwrap()
    }
    #[test]
    fn location_partial_and_full_position_share_the_same_rules() {
        let mut s = snapshot(serde_json::json!({"coordinate":null}));
        let mut location: Location = serde_json::from_value(serde_json::json!({"id":"l","mapId":"m","name":"L","coordinate":null,"incompleteCoordinate":{"x":0.2,"y":null},"note":null,"effect":null,"attachments":[],"createdAt":1,"updatedAt":1})).unwrap();
        s.locations.push(location.clone()); assert!(validate_snapshot(&s).is_ok());
        location.coordinate = Some(Coordinate { x: 0.2, y: 0.3 }); s.locations[0] = location.clone(); assert!(validate_snapshot(&s).is_err());
        location.coordinate = None;
        location.incomplete_coordinate = Some(IncompleteCoordinate { x: Some(Some(0.2)), y: Some(Some(0.3)) });
        s.locations[0] = location; assert!(validate_snapshot(&s).is_err());
    }
    #[test]
    fn incomplete_axes_are_preserved_and_two_representations_rejected() {
        let partial = snapshot(serde_json::json!({"coordinate":null,"incompleteCoordinate":{"x":0.25,"y":null}}));
        assert!(validate_snapshot(&partial).is_ok());
        let complete_in_axes = snapshot(serde_json::json!({"coordinate":null,"incompleteCoordinate":{"x":0.25,"y":0.5}}));
        assert!(validate_snapshot(&complete_in_axes).is_err());
        let duplicate = snapshot(serde_json::json!({"coordinate":{"x":0.25,"y":0.5},"incompleteCoordinate":{"x":0.25}}));
        assert!(validate_snapshot(&duplicate).is_err());
        let out_of_range = snapshot(serde_json::json!({"coordinate":null,"incompleteCoordinate":{"x":2}}));
        assert!(validate_snapshot(&out_of_range).is_err());
    }
}
