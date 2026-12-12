#[cfg(windows)]
use std::time::Duration;

use tauri::WebviewWindow;

use super::Handoff;

pub(super) async fn window_state(
    window: &WebviewWindow,
    reduce_motion: bool,
    capture: bool,
) -> Handoff {
    let mut input = Handoff {
        reduce_motion,
        ..Default::default()
    };
    if let (Ok(size), Ok(position)) = (window.inner_size(), window.outer_position()) {
        input.width = size.width;
        input.height = size.height;
        input.x = position.x;
        input.y = position.y;
        input.positioned = true;
    }
    #[cfg(not(windows))]
    let _ = capture;
    #[cfg(windows)]
    {
        let (pid, frame) = windows_capture(window, reduce_motion || !capture).await;
        input.browser_pid = pid;
        input.frame = frame;
    }
    input
}

#[cfg(windows)]
async fn windows_capture(window: &WebviewWindow, reduced: bool) -> (u32, Vec<u8>) {
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    };
    use windows::Win32::UI::Shell::SHCreateMemStream;

    let (send_pid, receive_pid) = tokio::sync::oneshot::channel();
    let (send_frame, receive_frame) = tokio::sync::oneshot::channel();
    let dispatched = window.with_webview(move |webview| unsafe {
        let Ok(view) = webview.controller().CoreWebView2() else {
            return;
        };
        let mut pid = 0;
        let _ = view.BrowserProcessId(&mut pid);
        let _ = send_pid.send(pid);
        if reduced {
            return;
        }
        let Some(stream) = SHCreateMemStream(None) else {
            return;
        };
        let captured = stream.clone();
        let handler = CapturePreviewCompletedHandler::create(Box::new(move |status| {
            if status.is_ok() {
                let _ = send_frame.send(read_capture(&captured).unwrap_or_default());
            }
            Ok(())
        }));
        let _ = view.CapturePreview(
            COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
            &stream,
            &handler,
        );
    });
    if dispatched.is_err() {
        return (0, Vec::new());
    }
    let timeout = Duration::from_millis(700);
    let pid = tokio::time::timeout(timeout, receive_pid).await;
    let frame = tokio::time::timeout(timeout, receive_frame).await;
    (
        pid.ok().and_then(Result::ok).unwrap_or_default(),
        frame.ok().and_then(Result::ok).unwrap_or_default(),
    )
}

#[cfg(windows)]
fn read_capture(stream: &windows::Win32::System::Com::IStream) -> windows::core::Result<Vec<u8>> {
    use windows::Win32::System::Com::STREAM_SEEK_SET;
    let mut bytes = Vec::new();
    let mut buffer = vec![0u8; 64 * 1024];
    unsafe {
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        loop {
            let mut read = 0;
            stream
                .Read(
                    buffer.as_mut_ptr().cast(),
                    buffer.len() as u32,
                    Some(&mut read),
                )
                .ok()?;
            bytes.extend_from_slice(&buffer[..read as usize]);
            if bytes.len() > super::MAX_FRAME_BYTES {
                return Ok(Vec::new());
            }
            if read < buffer.len() as u32 {
                return Ok(bytes);
            }
        }
    }
}

pub(super) struct BrowserProcess {
    #[cfg(windows)]
    handle: std::os::windows::io::OwnedHandle,
}

impl BrowserProcess {
    pub fn open(pid: u32) -> Option<Self> {
        #[cfg(windows)]
        {
            use std::os::windows::io::{FromRawHandle, OwnedHandle};
            use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
            if pid == 0 {
                return None;
            }
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            if !handle.is_null() {
                return Some(Self {
                    handle: unsafe { OwnedHandle::from_raw_handle(handle) },
                });
            }
        }
        #[cfg(not(windows))]
        let _ = pid;
        None
    }

    pub fn wait(&self) -> crate::core::error::CoreResult<()> {
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::{
                Foundation::WAIT_OBJECT_0, System::Threading::WaitForSingleObject,
            };
            let result = unsafe {
                WaitForSingleObject(
                    self.handle.as_raw_handle(),
                    Duration::from_secs(12).as_millis() as u32,
                )
            };
            if result != WAIT_OBJECT_0 {
                return Err(super::problem("旧窗口仍在使用数据目录，请稍后重试"));
            }
        }
        Ok(())
    }
}

pub(super) fn startup_error(message: &str) {
    eprintln!("{message}");
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
        let caption: Vec<_> = "Islune · 数据维护".encode_utf16().chain(Some(0)).collect();
        let text: Vec<_> = message.encode_utf16().chain(Some(0)).collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                caption.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
}
