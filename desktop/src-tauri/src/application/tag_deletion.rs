use super::{
    dto::{DeleteTagInput, DeleteTagPreview, TagReferencePolicy},
    AppError,
};
use crate::domain::model::Snapshot;

pub(super) fn preview(
    snapshot: &Snapshot,
    revision: u64,
    tag_id: &str,
) -> Result<DeleteTagPreview, AppError> {
    if !snapshot.tags.iter().any(|tag| tag.id == tag_id) {
        return Err(AppError::new("NOT_FOUND", "Tag not found"));
    }
    Ok(DeleteTagPreview {
        base_revision: revision,
        tag_id: tag_id.into(),
        affected_recipe_ids: snapshot
            .recipes
            .iter()
            .filter(|recipe| recipe.tags.iter().any(|id| id == tag_id))
            .map(|recipe| recipe.id.clone())
            .collect(),
        affected_group_ids: snapshot
            .groups
            .iter()
            .filter(|group| group.tags.iter().any(|id| id == tag_id))
            .map(|group| group.id.clone())
            .collect(),
        affected_location_ids: snapshot
            .locations
            .iter()
            .filter(|location| {
                location
                    .suggested_technique_tag_ids
                    .as_ref()
                    .is_some_and(|ids| ids.iter().any(|id| id == tag_id))
            })
            .map(|location| location.id.clone())
            .collect(),
        affected_map_notes: vec![],
    })
}

pub(super) fn delete(
    snapshot: &mut Snapshot,
    input: &DeleteTagInput,
) -> Result<Vec<String>, AppError> {
    if !input.updated_at.is_finite() || input.updated_at < 0.0 {
        return Err(AppError::new("INVALID_INPUT", "Invalid time"));
    }
    let impact = preview(snapshot, input.expected_revision, &input.tag_id)?;
    let matches = |id: &String| id == &input.tag_id;
    let used = !impact.affected_recipe_ids.is_empty()
        || !impact.affected_group_ids.is_empty()
        || !impact.affected_location_ids.is_empty();
    if used && matches!(input.references, TagReferencePolicy::Reject) {
        return Err(AppError::new("IN_USE", "Tag is referenced"));
    }
    for recipe in &mut snapshot.recipes {
        let len = recipe.tags.len();
        recipe.tags.retain(|id| !matches(id));
        if recipe.tags.len() != len {
            recipe.updated_at = input.updated_at;
        }
    }
    for group in &mut snapshot.groups {
        let len = group.tags.len();
        group.tags.retain(|id| !matches(id));
        if group.tags.len() != len {
            group.updated_at = input.updated_at;
        }
    }
    for location in &mut snapshot.locations {
        if let Some(ids) = &mut location.suggested_technique_tag_ids {
            let len = ids.len();
            ids.retain(|id| !matches(id));
            if ids.len() != len {
                location.updated_at = input.updated_at;
            }
        }
    }
    // F-17: legacy recipe.technique strings are not tag references.
    snapshot.tags.retain(|tag| tag.id != input.tag_id);
    Ok(impact.affected_recipe_ids)
}

pub(crate) fn check_map_note_references(input: &DeleteTagInput, actual: &[super::dto::MapNoteTagReference]) -> Result<(), AppError> {
    if matches!(input.references, TagReferencePolicy::Reject) && !actual.is_empty() {
        return Err(AppError::new("IN_USE", "Tag is referenced by a map note"));
    }
    if input.expected_map_notes.as_deref().unwrap_or_default() != actual {
        return Err(AppError::new("CONFLICT", "Map note tag references changed since preview"));
    }
    Ok(())
}
