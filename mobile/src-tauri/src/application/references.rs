use crate::domain::model::{Location, Recipe, Snapshot};
use std::collections::{HashMap, HashSet};

// Iteration order is part of the projection: stand precedes land for each recipe.
fn recipe_locations(recipe: &Recipe) -> impl Iterator<Item = (&str, &'static str)> {
    [
        (recipe.stand_location_id.as_deref(), "stand"),
        (recipe.land_location_id.as_deref(), "land"),
    ]
    .into_iter()
    .filter_map(|(id, role)| id.map(|id| (id, role)))
}

pub(super) struct ReferenceIndex<'a> {
    locations: HashMap<&'a str, &'a Location>,
    references: HashMap<&'a str, Vec<(&'a str, &'static str)>>,
}

impl<'a> ReferenceIndex<'a> {
    pub(super) fn new(snapshot: &'a Snapshot) -> Self {
        let mut locations = HashMap::new();
        for location in &snapshot.locations {
            locations.entry(location.id.as_str()).or_insert(location);
        }
        let mut references: HashMap<&str, Vec<(&str, &'static str)>> = HashMap::new();
        for recipe in &snapshot.recipes {
            for (id, role) in recipe_locations(recipe) {
                references.entry(id).or_default().push((&recipe.id, role));
            }
        }
        Self {
            locations,
            references,
        }
    }

    pub(super) fn location(&self, id: &str, map_id: &str) -> Option<&'a Location> {
        self.locations
            .get(id)
            .copied()
            .filter(|l| l.map_id == map_id)
    }

    pub(super) fn references(&self, id: &str) -> &[(&'a str, &'static str)] {
        self.references.get(id).map(Vec::as_slice).unwrap_or(&[])
    }
}

pub(super) fn affected_recipes(
    edited_id: &str,
    changed_locations: &HashSet<String>,
    before: &Snapshot,
    after: &Snapshot,
) -> Vec<String> {
    let mut affected = vec![edited_id.to_owned()];
    let mut seen = HashSet::from([edited_id]);
    for recipe in before.recipes.iter().chain(&after.recipes) {
        if recipe_locations(recipe).any(|(id, _)| changed_locations.contains(id))
            && seen.insert(&recipe.id)
        {
            affected.push(recipe.id.clone());
        }
    }
    affected
}
