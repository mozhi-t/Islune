#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(not(windows))]
fn main() {
    islune_core::run();
}

#[cfg(windows)]
fn main() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};

    // Keep the bundle marker in the executable where Tauri's packager patches it.
    std::hint::black_box(tauri::utils::platform::bundle_type());
    if let Err(error) = launch() {
        let text: Vec<_> = format!("无法加载 Islune 运行库。请重新安装 Islune。\n{error}")
            .encode_utf16()
            .chain([0])
            .collect();
        let title: Vec<_> = "Islune".encode_utf16().chain([0]).collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
        std::process::exit(1);
    }
}

#[cfg(windows)]
fn launch() -> std::io::Result<()> {
    use std::{env, io, os::windows::ffi::OsStrExt, path::Path};
    use windows_sys::Win32::System::LibraryLoader::{
        GetProcAddress, LOAD_LIBRARY_SEARCH_APPLICATION_DIR, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
        LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW,
    };

    let executable = env::current_exe()?.canonicalize()?;
    let directory = executable
        .parent()
        .ok_or_else(|| io::Error::other("无法定位程序目录"))?;
    let cargo_output = Path::new(env!("OUT_DIR"))
        .ancestors()
        .nth(3)
        .and_then(|path| path.canonicalize().ok());
    let core = if Some(directory) == cargo_output.as_deref() {
        directory.join("deps/islune_core.dll")
    } else {
        directory.join("islune_core.dll")
    };
    let path: Vec<_> = core.as_os_str().encode_wide().chain([0]).collect();
    // Resolve installed DLLs only from the application's own directory and System32.
    let module = unsafe {
        LoadLibraryExW(
            path.as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR
                | LOAD_LIBRARY_SEARCH_APPLICATION_DIR
                | LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
    };
    if module.is_null() {
        return Err(io::Error::last_os_error());
    }
    let entry = unsafe { GetProcAddress(module, c"islune_desktop_run".as_ptr().cast()) }
        .ok_or_else(io::Error::last_os_error)?;
    // The DLL exports this C entry point and stays loaded for the process lifetime.
    let run = unsafe {
        std::mem::transmute::<unsafe extern "system" fn() -> isize, unsafe extern "C" fn()>(entry)
    };
    unsafe { run() };
    Ok(())
}
