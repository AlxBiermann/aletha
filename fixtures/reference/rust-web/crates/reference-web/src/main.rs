use std::io;

use axum::Router;
use axum::http::header::CONTENT_TYPE;
use axum::response::IntoResponse;
use axum::routing::get;
use tokio::net::TcpListener;

const INDEX: &str = include_str!("../static/index.html");
const SCRIPT: &str = include_str!("../static/app.js");
const STYLES: &str = include_str!("../static/styles.css");

fn file(content_type: &'static str, body: &'static str) -> impl IntoResponse {
    ([(CONTENT_TYPE, content_type)], body)
}

async fn health() -> impl IntoResponse {
    let body = format!(r#"{{"ok":{}}}"#, reference_domain::healthy());
    ([(CONTENT_TYPE, "application/json")], body)
}

fn app() -> Router {
    Router::new()
        .route(
            "/",
            get(|| async { file("text/html; charset=utf-8", INDEX) }),
        )
        .route("/app.js", get(|| async { file("text/javascript", SCRIPT) }))
        .route("/styles.css", get(|| async { file("text/css", STYLES) }))
        .route("/api/health", get(health))
}

async fn serve(listener: TcpListener) -> io::Result<()> {
    axum::serve(listener, app()).await
}

fn main() -> io::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_io()
        .build()?;
    runtime.block_on(async {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        println!(
            "reference-web listening on http://{}",
            listener.local_addr()?
        );
        serve(listener).await
    })
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpStream};
    use std::sync::mpsc;
    use std::thread;

    use tokio::net::TcpListener;

    fn start() -> SocketAddr {
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_io()
                .build()
                .expect("runtime");
            runtime.block_on(async {
                let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
                sender
                    .send(listener.local_addr().expect("address"))
                    .expect("send");
                super::serve(listener).await.expect("serve");
            });
        });
        receiver.recv().expect("address")
    }

    fn get(address: SocketAddr, path: &str) -> String {
        let mut stream = TcpStream::connect(address).expect("connect");
        let request =
            format!("GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n");
        stream.write_all(request.as_bytes()).expect("request");
        let mut response = String::new();
        stream.read_to_string(&mut response).expect("response");
        response
    }

    #[test]
    fn serves_the_page_health_and_nothing_else() {
        let address = start();
        let page = get(address, "/");
        assert!(page.starts_with("HTTP/1.1 200 OK\r\n"), "{page}");
        assert!(
            page.contains("<title>Aletha reference app</title>"),
            "{page}"
        );
        let health = get(address, "/api/health");
        assert!(health.starts_with("HTTP/1.1 200 OK\r\n"), "{health}");
        assert!(
            health.contains("content-type: application/json\r\n"),
            "{health}"
        );
        assert!(health.ends_with("\r\n\r\n{\"ok\":true}"), "{health}");
        let source = get(address, "/src/main.rs");
        assert!(source.starts_with("HTTP/1.1 404 Not Found\r\n"), "{source}");
    }
}
