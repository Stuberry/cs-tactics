//! Original image requests never carry paths. Read outside the event loop
//! and restrict the route to the same library as the main application.
use crate::{adapters::display_ref, transport::AppState};
use tauri::{
    http::{header, Method, Request, Response, StatusCode},
    Manager, UriSchemeContext, UriSchemeResponder, Wry,
};

pub(crate) fn serve(
    ctx: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let source = (|| {
        if ctx.webview_label() != "main" || request.method() != Method::GET {
            return None;
        }
        let media = display_ref::parse(request.uri().path())?;
        let library = ctx.app_handle().try_state::<AppState>()?.library.clone()?;
        Some((library, media))
    })();
    tauri::async_runtime::spawn_blocking(move || {
        let image = source.and_then(|(library, media)| {
            let mime = match media.ext.as_str() {
                "jpg" => "image/jpeg",
                "png" => "image/png",
                "webp" => "image/webp",
                _ => return None,
            };
            Some((mime, library.display_bytes(&media).ok()?))
        });
        let mut response = match image {
            Some((mime, data)) => {
                let mut res = Response::new(data);
                res.headers_mut().insert(header::CONTENT_TYPE, header::HeaderValue::from_static(mime));
                res
            }
            None => {
                let mut res = Response::new(Vec::new());
                *res.status_mut() = StatusCode::NOT_FOUND;
                res
            }
        };
        response.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("private, no-store"));
        response.headers_mut().insert(header::X_CONTENT_TYPE_OPTIONS, header::HeaderValue::from_static("nosniff"));
        responder.respond(response);
    });
}
