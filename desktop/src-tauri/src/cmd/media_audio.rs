//! Cam's build: a transcript of a video keeps only the video's sound in its project folder.
//!
//! The player only plays sound, so a full copy of a 2 GB video in `Documents/Vibe` is dead weight.
//! AAC, ALAC and MP3 are copied as they are (no quality lost); anything else becomes AAC, which
//! the player can always open. A video with no sound or several sound tracks returns `None`, and
//! the caller copies the whole file as upstream does.

use crate::error::CommandResult;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::AppHandle;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Write the sound of `source` into `folder` as `audio.<ext>` and return that file name.
#[tauri::command]
pub async fn extract_audio_track(app_handle: AppHandle, source: PathBuf, folder: PathBuf) -> CommandResult<Option<String>> {
    let Some(ffmpeg) = crate::ffmpeg::recording_ffmpeg_path(&app_handle) else {
        return Ok(None);
    };
    let result = tauri::async_runtime::spawn_blocking(move || extract(&ffmpeg, &source, &folder))
        .await
        .map_err(|e| eyre::eyre!("{e}"))?;
    Ok(result)
}

fn command(ffmpeg: &Path) -> Command {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-nostdin"]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd
}

/// Codec names of the sound streams, read from ffmpeg's description of the input.
fn audio_codecs(ffmpeg: &Path, source: &Path) -> Vec<String> {
    let Ok(out) = command(ffmpeg).arg("-i").arg(source).output() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stderr)
        .lines()
        .filter(|line| line.trim_start().starts_with("Stream #"))
        .filter_map(|line| line.split(": Audio: ").nth(1))
        .map(|rest| rest.split([' ', ',']).next().unwrap_or_default().to_lowercase())
        .collect()
}

fn extract(ffmpeg: &Path, source: &Path, folder: &Path) -> Option<String> {
    let codecs = audio_codecs(ffmpeg, source);
    if codecs.len() != 1 {
        tracing::debug!("keeping the whole video: {} sound tracks in {}", codecs.len(), source.display());
        return None;
    }
    let (ext, codec_args): (&str, &[&str]) = match codecs[0].as_str() {
        "aac" | "alac" => ("m4a", &["-c:a", "copy", "-movflags", "+faststart"]),
        "mp3" => ("mp3", &["-c:a", "copy"]),
        _ => ("m4a", &["-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"]),
    };
    let name = format!("audio.{ext}");
    let partial = folder.join(format!(".audio-partial.{ext}"));
    let status = command(ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(source)
        .args(["-map", "0:a:0", "-vn", "-sn", "-dn"])
        .args(codec_args)
        .arg("-y")
        .arg(&partial)
        .status();
    let ok = status.is_ok_and(|s| s.success()) && partial.metadata().is_ok_and(|m| m.len() > 0);
    if ok && std::fs::rename(&partial, folder.join(&name)).is_ok() {
        tracing::info!("kept the sound of {} as {name} ({})", source.display(), codecs[0]);
        return Some(name);
    }
    let _ = std::fs::remove_file(&partial);
    tracing::warn!("could not take the sound out of {}; keeping the whole video", source.display());
    None
}
