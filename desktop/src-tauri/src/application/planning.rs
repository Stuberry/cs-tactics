//! Pure planning for the complete recipe-edit operation.
use super::{dto::*, ports::VersionedSnapshot, references, AppError};
use crate::domain::{model::*, rules::validate_snapshot};
use std::collections::HashSet;

const MAX_REVISION: u64 = 9_007_199_254_740_991;
fn err(code: &str, msg: &str) -> AppError {
    AppError::new(code, msg)
}
fn required<T>(current: &mut T, op: Option<FieldOp<T>>) -> Result<(), AppError> {
    match op {
        None => {}
        Some(FieldOp::Set { value }) => *current = value,
        Some(FieldOp::Clear {}) => {
            return Err(err("INVALID_INPUT", "Required field cannot be cleared"))
        }
    }
    Ok(())
}
fn optional<T>(current: &mut Option<T>, op: Option<FieldOp<T>>) {
    match op {
        None => {}
        Some(FieldOp::Set { value }) => *current = Some(value),
        Some(FieldOp::Clear {}) => *current = None,
    }
}
fn location_patch(location: &mut Location, patch: LocationPatch) -> Result<(), AppError> {
    required(&mut location.name, patch.name)?;
    if patch.coordinate.is_some() && patch.position.is_some() { return Err(err("INVALID_INPUT", "Conflicting location position operations")); }
    if let Some(op) = patch.coordinate {
        location.coordinate = match op { FieldOp::Set { value } => Some(value), FieldOp::Clear {} => None };
        location.incomplete_coordinate = None;
    }
    if let Some(op) = patch.position {
        match op {
            PositionIntent::Complete { coordinate } => { location.coordinate = Some(coordinate); location.incomplete_coordinate = None; }
            PositionIntent::Incomplete { coordinate } => { location.coordinate = None; location.incomplete_coordinate = Some(coordinate); }
            PositionIntent::Clear {} => { location.coordinate = None; location.incomplete_coordinate = None; }
        }
    }
    optional(&mut location.note, patch.note);
    optional(&mut location.effect, patch.effect);
    optional(&mut location.suggested_technique_tag_ids, patch.suggested_technique_tag_ids);
    required(&mut location.attachments, patch.attachments)?;
    Ok(())
}
fn recipe_patch(r: &mut Recipe, p: RecipePatch) -> Result<(), AppError> {
    required(&mut r.title, p.title)?;
    required(&mut r.kind, p.kind)?;
    required(&mut r.side, p.side)?;
    required(&mut r.technique, p.technique)?;
    optional(&mut r.aim, p.aim);
    optional(&mut r.effect, p.effect);
    optional(&mut r.effects, p.effects);
    optional(&mut r.technique_detail, p.technique_detail);
    optional(&mut r.text, p.text);
    optional(&mut r.notes, p.notes);
    optional(&mut r.source, p.source);
    optional(&mut r.video, p.video);
    required(&mut r.attachments, p.attachments)?;
    required(&mut r.tags, p.tags)?;
    required(&mut r.status, p.status)?;
    Ok(())
}

/// A validated candidate and its impact; callers cannot alter the plan's contents.
pub struct RecipeEditPlan {
    base_revision: u64,
    candidate: Snapshot,
    affected_recipe_ids: Vec<String>,
}
impl RecipeEditPlan {
    pub fn base_revision(&self) -> u64 {
        self.base_revision
    }
    pub fn candidate(&self) -> &Snapshot {
        &self.candidate
    }
    pub fn affected_recipe_ids(&self) -> &[String] {
        &self.affected_recipe_ids
    }
}

/// Computes an edit without mutating its inputs or performing IO.
pub fn plan_recipe_edit(
    loaded: &VersionedSnapshot,
    input: &EditRecipeInput,
) -> Result<RecipeEditPlan, AppError> {
    if input.expected_revision >= MAX_REVISION {
        return Err(err("INVALID_INPUT", "Invalid revision"));
    }
    if loaded.revision != input.expected_revision {
        return Err(err("CONFLICT", "Revision changed"));
    }
    validate_snapshot(&loaded.snapshot)?;
    let mut s = loaded.snapshot.clone();
    if !input.updated_at.is_finite() || input.updated_at < 0.0 {
        return Err(err("INVALID_INPUT", "Invalid time"));
    }
    let idx = s
        .recipes
        .iter()
        .position(|r| r.id == input.recipe_id)
        .ok_or_else(|| err("NOT_FOUND", "Recipe not found"))?;
    let before = &loaded.snapshot;
    let original = [
        s.recipes[idx].stand_location_id.clone(),
        s.recipes[idx].land_location_id.clone(),
    ];
    let map_id = s.recipes[idx].map_id.clone();
    let intents = [input.locations.stand.clone(), input.locations.land.clone()];
    recipe_patch(&mut s.recipes[idx], input.patch.clone())?;
    super::evidence::validate_changed_video(loaded.snapshot.recipes[idx].video.as_ref(), s.recipes[idx].video.as_ref())?;
    for intent in intents.iter().flatten() {
        if let LocationIntent::Create { location } = intent {
            s.locations.push(Location {
                id: location.id.clone(),
                map_id: map_id.clone(),
                name: location.name.clone(),
                coordinate: location.coordinate.clone(),
                incomplete_coordinate: location.incomplete_coordinate.clone(),
                note: location.note.clone(),
                effect: location.effect.clone(),
                attachments: location.attachments.clone(),
                suggested_technique_tag_ids: None,
                created_at: input.updated_at,
                updated_at: input.updated_at,
            })
        }
    }
    let mut changed = HashSet::new();
    for (role, intent) in intents.into_iter().enumerate() {
        let Some(intent) = intent else { continue };
        let mut new_ref = original[role].clone();
        match intent {
            LocationIntent::Keep {} => {}
            LocationIntent::Clear {} => new_ref = None,
            LocationIntent::Rebind { location_id } => new_ref = Some(location_id),
            LocationIntent::Create { location } => new_ref = Some(location.id),
            LocationIntent::EditShared { location_id, patch } => {
                if original[role].as_deref() != Some(&location_id) {
                    return Err(err("INVALID_INPUT", "Original role does not match"));
                }
                if !changed.insert(location_id.clone()) {
                    return Err(err("INVALID_INPUT", "Duplicate shared edit"));
                }
                let l = s
                    .locations
                    .iter_mut()
                    .find(|l| l.id == location_id)
                    .ok_or_else(|| err("NOT_FOUND", "Location not found"))?;
                location_patch(l, patch)?;
                l.updated_at = input.updated_at;
            }
            LocationIntent::MakeIndependent {
                location_id,
                new_location_id,
                patch,
            } => {
                if original[role].as_deref() != Some(&location_id) {
                    return Err(err("INVALID_INPUT", "Original role does not match"));
                }
                let mut l = before
                    .locations
                    .iter()
                    .find(|l| l.id == location_id)
                    .cloned()
                    .ok_or_else(|| err("NOT_FOUND", "Location not found"))?;
                l.id = new_location_id.clone();
                l.created_at = input.updated_at;
                l.updated_at = input.updated_at;
                location_patch(&mut l, patch)?;
                s.locations.push(l);
                new_ref = Some(new_location_id);
            }
        }
        if role == 0 {
            s.recipes[idx].stand_location_id = new_ref
        } else {
            s.recipes[idx].land_location_id = new_ref
        }
    }
    s.recipes[idx].updated_at = input.updated_at;
    let affected = references::affected_recipes(&input.recipe_id, &changed, before, &s);
    validate_snapshot(&s)?;
    Ok(RecipeEditPlan {
        base_revision: loaded.revision,
        candidate: s,
        affected_recipe_ids: affected,
    })
}

/// A validated standalone location edit and its affected recipes.
pub struct LocationEditPlan {
    base_revision: u64,
    candidate: Snapshot,
    affected_recipe_ids: Vec<String>,
}
impl LocationEditPlan {
    pub fn base_revision(&self) -> u64 { self.base_revision }
    pub fn candidate(&self) -> &Snapshot { &self.candidate }
    pub fn affected_recipe_ids(&self) -> &[String] { &self.affected_recipe_ids }
}

pub fn plan_location_edit(
    loaded: &VersionedSnapshot,
    input: &EditLocationInput,
) -> Result<LocationEditPlan, AppError> {
    if input.expected_revision >= MAX_REVISION {
        return Err(err("INVALID_INPUT", "Invalid revision"));
    }
    if loaded.revision != input.expected_revision {
        return Err(err("CONFLICT", "Revision changed"));
    }
    validate_snapshot(&loaded.snapshot)?;
    if !input.updated_at.is_finite() || input.updated_at < 0.0 {
        return Err(err("INVALID_INPUT", "Invalid time"));
    }
    let mut candidate = loaded.snapshot.clone();
    let location = candidate.locations.iter_mut()
        .find(|location| location.id == input.location_id)
        .ok_or_else(|| err("NOT_FOUND", "Location not found"))?;
    location_patch(location, input.patch.clone())?;
    location.updated_at = input.updated_at;
    validate_snapshot(&candidate)?;
    let index = references::ReferenceIndex::new(&loaded.snapshot);
    let mut seen = HashSet::new();
    let affected_recipe_ids = index.references(&input.location_id).iter()
        .filter_map(|(id, _)| if seen.insert(*id) { Some((*id).to_owned()) } else { None })
        .collect();
    Ok(LocationEditPlan { base_revision: loaded.revision, candidate, affected_recipe_ids })
}
