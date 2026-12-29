//! A small C ABI for the WebAssembly build (and any other host): the host
//! allocates buffers with `biber_alloc`, adds files to a session, runs it
//! and reads the results back.
//!
//! All functions take a session handle from `biber_session_new`. Byte
//! buffers are (pointer, length) pairs in this module's memory.

use std::collections::HashMap;

use crate::biber::{OutputFile, RunOutput};
use crate::run::RunInput;
use crate::session::Session;

/// A session plus the files and options of its next run and its last result.
pub struct FfiSession {
    session: Session,
    files: HashMap<String, Vec<u8>>,
    options: Vec<(String, String)>,
    out: RunOutput,
}

unsafe fn bytes<'a>(p: *const u8, n: usize) -> &'a [u8] {
    if p.is_null() || n == 0 { &[] } else { unsafe { std::slice::from_raw_parts(p, n) } }
}

unsafe fn string(p: *const u8, n: usize) -> String {
    String::from_utf8_lossy(unsafe { bytes(p, n) }).into_owned()
}

/// Allocate `n` bytes for the host to fill. Free with `biber_free`.
#[unsafe(no_mangle)]
pub extern "C" fn biber_alloc(n: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(n.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// Free a buffer from `biber_alloc`.
///
/// # Safety
/// `p` must come from `biber_alloc(n)` with the same `n`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn biber_free(p: *mut u8, n: usize) {
    if !p.is_null() {
        drop(unsafe { Vec::from_raw_parts(p, 0, n.max(1)) });
    }
}

/// A new session.
#[unsafe(no_mangle)]
pub extern "C" fn biber_session_new() -> *mut FfiSession {
    Box::into_raw(Box::new(FfiSession { session: Session::new(), files: HashMap::new(), options: Vec::new(), out: RunOutput::default() }))
}

/// Free a session.
///
/// # Safety
/// `s` must come from `biber_session_new` and not be used afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn biber_session_free(s: *mut FfiSession) {
    if !s.is_null() {
        drop(unsafe { Box::from_raw(s) });
    }
}

/// Set (or replace) a readable file.
///
/// # Safety
/// The pointers must be valid for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn biber_set_file(s: *mut FfiSession, name: *const u8, name_len: usize, data: *const u8, data_len: usize) {
    let s = unsafe { &mut *s };
    s.files.insert(unsafe { string(name, name_len) }, unsafe { bytes(data, data_len) }.to_vec());
}

/// Remove a readable file, if it was set: a later run finds no file of
/// that name.
///
/// # Safety
/// The pointers must be valid for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn biber_remove_file(s: *mut FfiSession, name: *const u8, name_len: usize) {
    let s = unsafe { &mut *s };
    s.files.remove(&unsafe { string(name, name_len) });
}

/// Set a biber option (name with `_`, value; "1" for flags).
///
/// # Safety
/// The pointers must be valid for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn biber_set_option(s: *mut FfiSession, name: *const u8, name_len: usize, val: *const u8, val_len: usize) {
    let s = unsafe { &mut *s };
    let k = unsafe { string(name, name_len) };
    let v = unsafe { string(val, val_len) };
    s.options.retain(|(o, _)| *o != k);
    s.options.push((k, v));
}

/// Run on the control file `bcf_name` (one of the files set). Returns the
/// exit status; read the outputs with `biber_bbl`/`biber_blg`.
///
/// # Safety
/// The pointers must be valid for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn biber_run(s: *mut FfiSession, bcf_name: *const u8, bcf_name_len: usize) -> i32 {
    let s = unsafe { &mut *s };
    let name = unsafe { string(bcf_name, bcf_name_len) };
    let bcf = s.files.get(&name).cloned().unwrap_or_default();
    let input = RunInput { bcf_name: &name, bcf: &bcf, options: &s.options };
    s.out = s.session.run(&input, &s.files);
    s.out.exit
}

/// The last run's .bbl: writes its length to `len` and returns a pointer
/// valid until the next run.
///
/// # Safety
/// `len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn biber_bbl(s: *const FfiSession, len: *mut usize) -> *const u8 {
    let s = unsafe { &*s };
    unsafe { *len = s.out.bbl.len() };
    s.out.bbl.as_ptr()
}

/// What the last run did to its .bbl file: 0 wrote it with `biber_bbl`'s
/// bytes (empty after a fatal error), 1 left it as it was (biber stopped
/// before it opened it), 2 deleted it (a malformed control file): the host
/// must then remove any .bbl it has.
///
/// # Safety
/// `s` must come from `biber_session_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn biber_output_file(s: *const FfiSession) -> i32 {
    let s = unsafe { &*s };
    match s.out.output {
        OutputFile::Written => 0,
        OutputFile::Kept => 1,
        OutputFile::Deleted => 2,
    }
}

/// The last run's .blg, like `biber_bbl`.
///
/// # Safety
/// `len` must be writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn biber_blg(s: *const FfiSession, len: *mut usize) -> *const u8 {
    let s = unsafe { &*s };
    unsafe { *len = s.out.blg.len() };
    s.out.blg.as_ptr()
}
