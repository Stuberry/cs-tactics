use super::AppError;
use crate::domain::{
    media_refs::collect_media_refs,
    model::{Attachment, Coordinate, MediaRef, Side, Snapshot, VideoRef},
    rules::{attachments, coordinate, unique},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    io::{self, Write},
};
use ts_rs::TS;

pub(crate) const MAX_REVISION: u64 = 9_007_199_254_740_991;
pub(crate) const MAX_MAP_BYTES: usize = 16 * 1024 * 1024;
pub(crate) type LibraryMapTools = BTreeMap<String, VersionedMapTools>;

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Wallbang {
    pub id: String,
    pub title: String,
    pub attack: Coordinate,
    pub target: Coordinate,
    pub text: String,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum MapAnnotationKind {
    #[default]
    Pen,
    Arrow,
    Rectangle,
    Ellipse,
    Text,
    /// A reference to a lineup in the lineup library; drawn from the lineup's own positions.
    Lineup,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum LineupDisplay {
    /// Stand position, dashed path, landing icon.
    #[default]
    Path,
    /// Landing icon only.
    Landing,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MapAnnotation {
    pub id: String,
    pub points: Vec<Coordinate>,
    pub color: String,
    pub width: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kind: Option<MapAnnotationKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub recipe_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub display: Option<LineupDisplay>,
}

impl MapAnnotation {
    fn lineup_id(&self) -> Option<&String> {
        (self.kind == Some(MapAnnotationKind::Lineup)).then_some(self.recipe_id.as_ref()).flatten()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MapNote {
    pub id: String,
    pub title: String,
    pub text: String,
    pub tag_ids: Vec<String>,
    pub coordinate: Option<Coordinate>,
    pub attachments: Vec<Attachment>,
    pub video: Option<VideoRef>,
    /// Lineups this note refers to, in the order they were added.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<String>>", optional)]
    pub recipe_ids: Vec<String>,
}

pub(crate) const MAX_LAYER_DEPTH: usize = 4;
pub(crate) const MAX_LAYERS: usize = 256;

/// One canvas layer (a tactic). Layers nest like layer groups; array order is bottom to top.
#[derive(Debug, Clone, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MapLayer {
    pub id: String,
    pub title: String,
    pub text: String,
    pub tag_ids: Vec<String>,
    pub side: Side,
    pub color: String,
    pub locked: bool,
    pub annotations: Vec<MapAnnotation>,
    #[serde(default)]
    pub children: Vec<MapLayer>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct MapToolsData {
    pub wallbangs: Vec<Wallbang>,
    /// The base layer (the original single canvas).
    pub annotations: Vec<MapAnnotation>,
    pub notes: Vec<MapNote>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<MapLayer>>", optional)]
    pub layers: Vec<MapLayer>,
}

fn hex_color(color: &str) -> bool {
    color.len() == 7 && color.starts_with('#') && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

fn validate_annotation(item: &MapAnnotation) -> Result<(), AppError> {
    let point_count = item.points.len();
    let text = item.text.as_deref();
    let lineup = item.kind == Some(MapAnnotationKind::Lineup);
    if !lineup && (item.recipe_id.is_some() || item.display.is_some()) {
        return Err(invalid("Invalid map annotation"));
    }
    let valid_shape = match item.kind.unwrap_or_default() {
        MapAnnotationKind::Pen => (1..=8192).contains(&point_count) && text.is_none(),
        // The point anchors the optional caption; position comes from the lineup.
        MapAnnotationKind::Lineup => {
            point_count == 1
                && item.recipe_id.as_deref().is_some_and(|id| !id.is_empty() && id.len() <= 128)
                && text.is_none_or(|s| !s.trim().is_empty() && s.len() <= 2000)
        }
        MapAnnotationKind::Arrow | MapAnnotationKind::Rectangle | MapAnnotationKind::Ellipse => {
            point_count == 2 && text.is_none()
        }
        MapAnnotationKind::Text => {
            point_count == 1 && text.is_some_and(|s| !s.trim().is_empty() && s.len() <= 2000)
        }
    };
    if !valid_shape || !(item.width > 0.0 && item.width <= 1.0) || !hex_color(&item.color) {
        return Err(invalid("Invalid map annotation"));
    }
    for point in &item.points {
        coordinate(point)?;
    }
    Ok(())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct VersionedMapTools {
    #[ts(type = "number")]
    pub revision: u64,
    pub data: MapToolsData,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct SaveMapToolsInput {
    pub map_id: String,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub data: MapToolsData,
}

fn invalid(message: &str) -> AppError {
    AppError::new("INVALID_INPUT", message)
}

fn validate_text(title: &str, text: &str) -> Result<(), AppError> {
    // The bold lead is optional; a record needs either a lead or body text.
    if (title.trim().is_empty() && text.trim().is_empty()) || title.len() > 512 || text.len() > 65_536 {
        return Err(invalid("Map text is empty or exceeds the size limit"));
    }
    Ok(())
}

fn has_video_extension(raw: &str) -> bool {
    let filename = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let Some((stem, extension)) = filename.rsplit_once('.') else { return false };
    !stem.is_empty() && ["mp4", "m4v", "mov", "mkv", "webm", "avi", "mpeg", "mpg"]
        .iter().any(|known| known.eq_ignore_ascii_case(extension))
}

fn absolute_video_reference(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    let windows_drive = matches!(bytes, [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic());
    (raw.starts_with('/') || raw.starts_with("\\\\") || windows_drive)
        && !raw.contains('\0') && has_video_extension(raw)
}

#[cfg(feature = "desktop")]
pub(crate) fn local_video_path(raw: &str) -> Option<&std::path::Path> {
    let path = std::path::Path::new(raw);
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    (path.is_absolute() && ["mp4", "m4v", "mov", "mkv", "webm", "avi", "mpeg", "mpg"].contains(&extension.as_str()))
        .then_some(path)
}

fn validate_video(video: &VideoRef) -> Result<(), AppError> {
    super::evidence::validate_changed_video(None, Some(video))?;
    match video.kind.as_str() {
        "url" if video.url.is_some() && video.file.is_none() => Ok(()),
        "local" if video.url.is_none() && video.file.as_deref().is_some_and(absolute_video_reference) => Ok(()),
        _ => Err(invalid("Video must be an HTTP(S) URL or an absolute video file path")),
    }
}

impl MapToolsData {
    pub(crate) fn write_payload(&self, writer: impl Write) -> Result<(), AppError> {
        struct Bounded<W> {
            writer: W,
            remaining: usize,
            overflow: bool,
        }
        impl<W: Write> Write for Bounded<W> {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                if bytes.len() > self.remaining {
                    self.overflow = true;
                    return Err(io::Error::other("Map tools payload exceeds size limit"));
                }
                let written = self.writer.write(bytes)?;
                self.remaining -= written;
                Ok(written)
            }

            fn flush(&mut self) -> io::Result<()> {
                self.writer.flush()
            }
        }
        let mut writer = Bounded { writer, remaining: MAX_MAP_BYTES, overflow: false };
        serde_json::to_writer(&mut writer, self).map_err(|error| {
            if writer.overflow { invalid("Map tools data exceeds the size limit") }
            else { AppError::new("STORAGE", &error.to_string()) }
        })
    }

    pub(crate) fn validate(&self) -> Result<(), AppError> {
        unique(self.wallbangs.iter().map(|item| &item.id))?;
        unique(self.all_annotations().map(|item| &item.id))?;
        unique(self.notes.iter().map(|item| &item.id))?;
        unique(self.all_layers().iter().map(|layer| &layer.id))?;
        if self.all_annotations().map(|item| item.points.len()).sum::<usize>() > 100_000 {
            return Err(invalid("Too many annotation points on this map"));
        }
        for item in &self.wallbangs {
            validate_text(&item.title, &item.text)?;
            coordinate(&item.attack)?;
            coordinate(&item.target)?;
            if item.attack == item.target {
                return Err(invalid("Attack and target must be different map positions"));
            }
        }
        for item in self.all_annotations() {
            validate_annotation(item)?;
        }
        let mut layers = 0;
        let mut stack: Vec<(&MapLayer, usize)> = self.layers.iter().map(|layer| (layer, 1)).collect();
        while let Some((layer, depth)) = stack.pop() {
            layers += 1;
            if depth > MAX_LAYER_DEPTH || layers > MAX_LAYERS {
                return Err(invalid("Too many or too deeply nested map layers"));
            }
            validate_text(&layer.title, &layer.text)?;
            unique(layer.tag_ids.iter())?;
            if !hex_color(&layer.color) {
                return Err(invalid("Invalid map layer color"));
            }
            stack.extend(layer.children.iter().map(|child| (child, depth + 1)));
        }
        for note in &self.notes {
            validate_text(&note.title, &note.text)?;
            unique(note.tag_ids.iter())?;
            unique(note.recipe_ids.iter())?;
            if note.recipe_ids.len() > 256 {
                return Err(invalid("Too many lineup references in a map note"));
            }
            if let Some(point) = &note.coordinate {
                coordinate(point)?;
            }
            attachments(&note.attachments)?;
            if let Some(video) = &note.video {
                validate_video(video)?;
            }
        }
        Ok(())
    }

    /// Every layer, parents before their children.
    pub(crate) fn all_layers(&self) -> Vec<&MapLayer> {
        let mut out = Vec::new();
        let mut stack: Vec<&MapLayer> = self.layers.iter().rev().collect();
        while let Some(layer) = stack.pop() {
            out.push(layer);
            stack.extend(layer.children.iter().rev());
        }
        out
    }

    fn for_each_layer_mut(layers: &mut [MapLayer], f: &mut impl FnMut(&mut MapLayer)) {
        for layer in layers {
            f(layer);
            Self::for_each_layer_mut(&mut layer.children, f);
        }
    }

    /// Base-layer annotations, then every layer's.
    pub(crate) fn all_annotations(&self) -> impl Iterator<Item = &MapAnnotation> {
        self.annotations.iter().chain(self.all_layers().into_iter().flat_map(|layer| layer.annotations.iter()))
    }

    /// Every lineup this map's tools refer to.
    pub(crate) fn recipe_refs(&self) -> impl Iterator<Item = &String> {
        self.all_annotations().filter_map(MapAnnotation::lineup_id)
            .chain(self.notes.iter().flat_map(|note| &note.recipe_ids))
    }

    /// Notes and layers carrying tags, as (id, tag ids).
    pub(crate) fn tag_holders(&self) -> impl Iterator<Item = (&String, &Vec<String>)> {
        self.notes.iter().map(|note| (&note.id, &note.tag_ids))
            .chain(self.all_layers().into_iter().map(|layer| (&layer.id, &layer.tag_ids)))
    }

    /// Drops tags `keep` rejects from notes and layers. Returns whether anything changed.
    pub(crate) fn retain_tags(&mut self, keep: impl Fn(&str) -> bool) -> bool {
        let mut changed = false;
        for note in &mut self.notes {
            let before = note.tag_ids.len();
            note.tag_ids.retain(|id| keep(id));
            changed |= before != note.tag_ids.len();
        }
        Self::for_each_layer_mut(&mut self.layers, &mut |layer| {
            let before = layer.tag_ids.len();
            layer.tag_ids.retain(|id| keep(id));
            changed |= before != layer.tag_ids.len();
        });
        changed
    }

    /// Drops references to lineups `keep` rejects. Returns whether anything changed.
    pub(crate) fn retain_recipe_refs(&mut self, keep: impl Fn(&str) -> bool) -> bool {
        let mut changed = false;
        let mut prune = |items: &mut Vec<MapAnnotation>| {
            let before = items.len();
            items.retain(|item| item.lineup_id().is_none_or(|id| keep(id)));
            changed |= before != items.len();
        };
        prune(&mut self.annotations);
        Self::for_each_layer_mut(&mut self.layers, &mut |layer| prune(&mut layer.annotations));
        for note in &mut self.notes {
            let before = note.recipe_ids.len();
            note.recipe_ids.retain(|id| keep(id));
            changed |= before != note.recipe_ids.len();
        }
        changed
    }

    pub(crate) fn media_refs(&self) -> impl Iterator<Item = &MediaRef> {
        self.notes.iter().flat_map(|note| note.attachments.iter().map(|item| &item.media))
    }
}

pub(crate) fn validate_library(snapshot: &Snapshot, maps: &LibraryMapTools) -> Result<(), AppError> {
    let map_ids: HashSet<_> = snapshot.maps.iter().map(|map| &map.id).collect();
    let tag_ids: HashSet<_> = snapshot.tags.iter().map(|tag| &tag.id).collect();
    let recipe_maps: BTreeMap<_, _> = snapshot.recipes.iter().map(|recipe| (&recipe.id, &recipe.map_id)).collect();
    for (map_id, state) in maps {
        if !map_ids.contains(map_id) || !(1..=MAX_REVISION).contains(&state.revision) {
            return Err(invalid("Invalid map tool map or revision"));
        }
        state.data.validate()?;
        if state.data.tag_holders().flat_map(|(_, tags)| tags).any(|id| !tag_ids.contains(id)) {
            return Err(invalid("Unknown map note tag"));
        }
        if state.data.recipe_refs().any(|id| recipe_maps.get(id) != Some(&map_id)) {
            return Err(invalid("Unknown lineup reference"));
        }
    }
    Ok(())
}

pub(crate) fn library_media_refs(snapshot: &Snapshot, maps: &LibraryMapTools) -> Result<BTreeMap<String, MediaRef>, AppError> {
    let conflict = || AppError::new("MEDIA", "Conflicting media metadata");
    let mut refs = collect_media_refs(snapshot).map_err(|_| conflict())?;
    add_media_refs(&mut refs, maps.values().flat_map(|state| state.data.media_refs()))?;
    Ok(refs)
}

pub(crate) fn add_media_refs<'a>(refs: &mut BTreeMap<String, MediaRef>, additions: impl Iterator<Item = &'a MediaRef>) -> Result<(), AppError> {
    for reference in additions {
        if let Some(known) = refs.get(&reference.hash) {
            if reference != known {
                return Err(AppError::new("MEDIA", "Conflicting media metadata"));
            }
        } else {
            refs.insert(reference.hash.clone(), reference.clone());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combined_map_payload_is_bounded_even_with_valid_text_lengths() {
        let data = MapToolsData {
            notes: (0..256).map(|index| MapNote {
                id: format!("note-{index}"), title: "Note".into(), text: "x".repeat(65_536),
                tag_ids: vec![], coordinate: None, attachments: vec![], video: None, recipe_ids: vec![],
            }).collect(),
            ..Default::default()
        };
        data.validate().unwrap();
        assert_eq!(data.write_payload(io::sink()).unwrap_err().code, "INVALID_INPUT");
    }

    #[test]
    fn note_lead_is_optional_but_a_note_needs_some_text() {
        let note = |title: &str, text: &str| MapToolsData {
            notes: vec![MapNote {
                id: "note".into(), title: title.into(), text: text.into(),
                tag_ids: vec![], coordinate: None, attachments: vec![], video: None, recipe_ids: vec![],
            }],
            ..Default::default()
        };
        note("", "body only").validate().unwrap();
        note("Lead only", "").validate().unwrap();
        assert_eq!(note(" ", "\n").validate().unwrap_err().code, "INVALID_INPUT");
    }

    fn layer(id: &str, children: Vec<MapLayer>) -> MapLayer {
        MapLayer {
            id: id.into(), title: id.into(), text: String::new(), tag_ids: vec![], side: Side::Both,
            color: "#FFCD70".into(), locked: false, annotations: vec![], children,
        }
    }

    #[test]
    fn layers_nest_up_to_four_levels_with_ids_unique_across_the_map() {
        let nested = |depth: usize| {
            let mut current = layer(&format!("l{depth}"), vec![]);
            for level in (1..depth).rev() {
                current = layer(&format!("l{level}"), vec![current]);
            }
            MapToolsData { layers: vec![current], ..Default::default() }
        };
        nested(MAX_LAYER_DEPTH).validate().unwrap();
        assert_eq!(nested(MAX_LAYER_DEPTH + 1).validate().unwrap_err().code, "INVALID_INPUT");
        let twice = MapToolsData { layers: vec![layer("a", vec![layer("a", vec![])])], ..Default::default() };
        assert_eq!(twice.validate().unwrap_err().code, "DUPLICATE_ID");
        let pen = |id: &str| MapAnnotation {
            id: id.into(), points: vec![Coordinate { x: 0.1, y: 0.1 }], color: "#FFFFFF".into(), width: 0.003,
            kind: None, text: None, recipe_id: None, display: None,
        };
        let mut shared = layer("b", vec![]);
        shared.annotations.push(pen("same"));
        let clash = MapToolsData { annotations: vec![pen("same")], layers: vec![shared], ..Default::default() };
        assert_eq!(clash.validate().unwrap_err().code, "DUPLICATE_ID");
        let mut untitled = layer("c", vec![]);
        untitled.title.clear();
        assert_eq!(MapToolsData { layers: vec![untitled], ..Default::default() }.validate().unwrap_err().code, "INVALID_INPUT");
    }

    #[test]
    fn layer_tags_and_lineup_references_are_pruned_recursively() {
        let lineup = |id: &str, recipe: &str| MapAnnotation {
            id: id.into(), points: vec![Coordinate { x: 0.5, y: 0.5 }], color: "#FFFFFF".into(), width: 0.003,
            kind: Some(MapAnnotationKind::Lineup), text: None, recipe_id: Some(recipe.into()), display: None,
        };
        let mut child = layer("child", vec![]);
        child.tag_ids = vec!["gone".into(), "kept".into()];
        child.annotations = vec![lineup("x", "deleted"), lineup("y", "kept")];
        let mut data = MapToolsData { layers: vec![layer("parent", vec![child])], ..Default::default() };
        assert_eq!(data.tag_holders().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["parent", "child"]);
        assert!(data.retain_tags(|id| id != "gone"));
        assert!(data.retain_recipe_refs(|id| id != "deleted"));
        assert!(!data.retain_recipe_refs(|id| id != "deleted"));
        let child = &data.layers[0].children[0];
        assert_eq!(child.tag_ids, ["kept"]);
        assert_eq!(child.annotations.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["y"]);
    }
}
