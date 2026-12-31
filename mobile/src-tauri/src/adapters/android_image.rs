//! Decode only a small raster for a thumbnail. Running on the image worker
//! keeps both the decoder and PNG encoder off Android's main thread.
use crate::domain::model::MediaRef;
use crate::application::AppError;
use image::{DynamicImage, RgbaImage};
use jni::{objects::JValue, JNIEnv, JavaVM};

pub(super) fn thumbnail(bytes: &[u8], media: &MediaRef) -> Result<DynamicImage, AppError> {
    let fail = |_| AppError::new("MEDIA", "Android could not decode the image");
    // SAFETY: Tao sets the process-wide JavaVM pointer when it creates the
    // Android application context, before any Tauri commands can run.
    let vm = unsafe { JavaVM::from_raw(ndk_context::android_context().vm().cast()) }.map_err(fail)?;
    let mut env = vm.attach_current_thread().map_err(fail)?;
    let result = env.with_local_frame(16, |env| sample(env, bytes, media.w.max(media.h)));
    if result.is_err() {
        // A corrupt input can raise a Java exception. Do not leave it pending
        // on a reusable worker thread or retry with a full-size allocation.
        let _ = env.exception_clear();
    }
    result.map_err(fail)?.ok_or_else(|| AppError::new("MEDIA", "Invalid Android thumbnail"))
}

fn sample(env: &mut JNIEnv<'_>, bytes: &[u8], longest: u64) -> jni::errors::Result<Option<DynamicImage>> {
    let options = env.new_object("android/graphics/BitmapFactory$Options", "()V", &[])?;
    let mut step: i32 = 1;
    while longest >= 640 * step as u64 { step *= 2; }
    env.set_field(&options, "inSampleSize", "I", JValue::Int(step))?;
    let data = env.byte_array_from_slice(bytes)?;
    let bitmap = env.call_static_method(
        "android/graphics/BitmapFactory", "decodeByteArray",
        "([BIILandroid/graphics/BitmapFactory$Options;)Landroid/graphics/Bitmap;",
        &[JValue::Object(&data), JValue::Int(0), JValue::Int(bytes.len() as i32), JValue::Object(&options)],
    )?.l()?;
    if bitmap.is_null() { return Ok(None); }
    let w = env.call_method(&bitmap, "getWidth", "()I", &[])?.i()?;
    let h = env.call_method(&bitmap, "getHeight", "()I", &[])?.i()?;
    if !(1..=640).contains(&w) || !(1..=640).contains(&h) {
        env.call_method(&bitmap, "recycle", "()V", &[])?;
        return Ok(None);
    }
    let pixels = env.new_int_array(w * h)?;
    env.call_method(&bitmap, "getPixels", "([IIIIIII)V", &[
        JValue::Object(&pixels), JValue::Int(0), JValue::Int(w), JValue::Int(0),
        JValue::Int(0), JValue::Int(w), JValue::Int(h),
    ])?;
    env.call_method(&bitmap, "recycle", "()V", &[])?;
    let mut argb = vec![0; (w * h) as usize];
    env.get_int_array_region(&pixels, 0, &mut argb)?;
    let rgba = argb.into_iter().flat_map(|v| v.rotate_left(8).to_be_bytes()).collect();
    Ok(RgbaImage::from_raw(w as u32, h as u32, rgba).map(DynamicImage::ImageRgba8))
}
