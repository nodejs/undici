use std::{env, error::Error, fs, io::ErrorKind, path::Path};

use base64::{Engine, engine::general_purpose::STANDARD};
use milo_build_scripts::{BuildInfo, get_build_info};
use serde_json::Value;

const ENUMS: &[(&str, &str)] = &[
  ("ERROR_", "Errors"),
  ("METHOD_", "Methods"),
  ("CALLBACK_", "Callbacks"),
  ("CALLBACK_ACTIVE_", "CallbackActives"),
  ("EVENT_", "Events"),
  ("EVENT_ACTIVE_", "EventActives"),
  ("STATE_", "States"),
  ("PARSER_FIELD_", "ParserFields"),
];

enum GetterType {
  Bool,
  Number,
  BigInt,
  String,
}

const GETTERS: &[(&str, GetterType, &str)] = &[
  ("isAutodetect", GetterType::Bool, "is_autodetect"),
  ("isRequest", GetterType::Bool, "is_request"),
  ("isPaused", GetterType::Bool, "is_paused"),
  ("shouldManageUnconsumed", GetterType::Bool, "should_manage_unconsumed"),
  (
    "shouldSuspendAfterHeaders",
    GetterType::Bool,
    "should_suspend_after_headers",
  ),
  ("getMaxStartLineLength", GetterType::Number, "get_max_start_line_length"),
  ("shouldRequireHost", GetterType::Bool, "should_require_host"),
  ("getMaxFieldLength", GetterType::Number, "get_max_field_length"),
  ("getMaxFieldsBytes", GetterType::Number, "get_max_fields_bytes"),
  ("getMaxFieldsCount", GetterType::Number, "get_max_fields_count"),
  ("getMaxBodyPayload", GetterType::BigInt, "get_max_body_payload"),
  (
    "shouldContinueWithoutData",
    GetterType::Bool,
    "should_continue_without_data",
  ),
  ("isConnect", GetterType::Bool, "is_connect"),
  ("isDebug", GetterType::Bool, "is_debug"),
  ("shouldSkipBody", GetterType::Bool, "should_skip_body"),
  ("getState", GetterType::Number, "get_state"),
  ("getPosition", GetterType::Number, "get_position"),
  ("getParsed", GetterType::BigInt, "get_parsed"),
  ("getErrorCode", GetterType::Number, "get_error_code"),
  ("getMethod", GetterType::Number, "get_method"),
  ("getStatus", GetterType::Number, "get_status"),
  ("hasConnectionClose", GetterType::Bool, "has_connection_close"),
  ("hasConnectionUpgrade", GetterType::Bool, "has_connection_upgrade"),
  ("getContentLength", GetterType::BigInt, "get_content_length"),
  ("getChunkSize", GetterType::BigInt, "get_chunk_size"),
  (
    "getRemainingContentLength",
    GetterType::BigInt,
    "get_remaining_content_length",
  ),
  ("getRemainingChunkSize", GetterType::BigInt, "get_remaining_chunk_size"),
  ("hasContentLength", GetterType::Bool, "has_content_length"),
  ("hasTransferEncoding", GetterType::Bool, "has_transfer_encoding"),
  (
    "hasChunkedTransferEncoding",
    GetterType::Bool,
    "has_chunked_transfer_encoding",
  ),
  ("hasUpgrade", GetterType::Bool, "has_upgrade"),
  ("hasTrailers", GetterType::Bool, "has_trailers"),
  ("getErrorDescription", GetterType::String, "get_error_description_raw"),
];

const SETTERS: &[(&str, &str)] = &[
  ("setShouldAutodetect", "set_should_autodetect"),
  ("setShouldContinueWithoutData", "set_should_continue_without_data"),
  ("setIsRequest", "set_is_request"),
  ("setIsConnect", "set_is_connect"),
  ("setDebug", "set_debug"),
  ("setShouldManageUnconsumed", "set_should_manage_unconsumed"),
  ("setShouldSuspendAfterHeaders", "set_should_suspend_after_headers"),
  ("setShouldRequireHost", "set_should_require_host"),
  ("setMaxStartLineLength", "set_max_start_line_length"),
  ("setMaxFieldLength", "set_max_field_length"),
  ("setMaxFieldsBytes", "set_max_fields_bytes"),
  ("setMaxFieldsCount", "set_max_fields_count"),
  ("setMaxBodyPayload", "set_max_body_payload"),
  ("setShouldSkipBody", "set_should_skip_body"),
  ("setActiveCallbacks", "set_active_callbacks"),
  ("setActiveEvents", "set_active_events"),
];

fn get_callbacks(info: &BuildInfo) -> Vec<(&str, &Value)> {
  info
    .constants
    .iter()
    .filter(|(key, _)| key.starts_with("CALLBACK_") && !key.starts_with("CALLBACK_ACTIVE"))
    .map(|(key, value)| (key.as_str(), value))
    .collect()
}

fn generate_enums(info: &BuildInfo) -> String {
  let mut replacement = String::new();
  for &(selector, name) in ENUMS {
    let mut matching = info
      .constants
      .iter()
      .filter(|(key, _)| key.starts_with(selector))
      .collect::<Vec<_>>();
    let mut suffix = "";
    if selector == "CALLBACK_" {
      matching.retain(|(key, _)| !key.starts_with("CALLBACK_ACTIVE"));
    } else if selector == "EVENT_" {
      matching.retain(|(key, _)| !key.starts_with("EVENT_ACTIVE_"));
    } else if selector == "CALLBACK_ACTIVE_" || selector == "EVENT_ACTIVE_" {
      suffix = "n";
    }
    let entries = matching
      .iter()
      .map(|(key, value)| format!("  {}: {value}{suffix}", &key[selector.len()..]))
      .chain(
        matching
          .iter()
          .map(|(key, value)| format!("  {value}{suffix}: '{}'", &key[selector.len()..])),
      )
      .collect::<Vec<_>>()
      .join(",\n");
    replacement.push_str(&format!(
      r#"const {name} = Object.freeze({{
{entries}
}})

"#
    ));
  }
  replacement.trim_end().to_owned()
}

fn generate_enums_lists() -> String {
  ENUMS
    .iter()
    .map(|(_, name)| format!("{name},"))
    .collect::<Vec<_>>()
    .join("\n")
}

fn generate_constants(info: &BuildInfo) -> String {
  info
    .constants
    .iter()
    .map(|(key, value)| {
      let mut value = value.to_string();
      if key.starts_with("CALLBACK_ACTIVE_") || key.starts_with("EVENT_ACTIVE_") {
        value.push('n');
      }
      format!("{key}: {value},")
    })
    .collect::<Vec<_>>()
    .join("\n")
}

fn generate_getters() -> String {
  let mut replacement = String::new();
  for (getter, kind, raw_getter) in GETTERS {
    let call = format!("this.{raw_getter}(parser)");
    let body = match kind {
      GetterType::Bool => format!("  return {call} !== 0"),
      GetterType::Number => format!("  return {call} >>> 0"),
      GetterType::BigInt => format!("  return BigInt.asUintN(64, {call})"),
      GetterType::String => {
        format!(
          r#"  const raw = {call}
  const len = Number(BigInt.asUintN(32, raw))
  const ptr = Number(raw >> 32n)
  return textDecoder.decode(new Uint8Array(this.memory.buffer, ptr, len))"#
        )
      }
    };
    replacement.push_str(&format!(
      r#"function {getter} (parser) {{
{body}
}}

"#
    ));
  }
  replacement.trim_end().to_owned()
}

fn generate_setters() -> String {
  let mut replacement = String::new();
  for (setter, raw_setter) in SETTERS {
    replacement.push_str(&format!(
      r#"function {setter} (parser, value) {{
  this.{raw_setter}(parser, value)
}}

"#
    ));
  }
  replacement.trim_end().to_owned()
}

fn generate_getters_list() -> String {
  GETTERS
    .iter()
    .map(|(name, _, _)| format!("{name}: {name}.bind(wasm),"))
    .collect::<Vec<_>>()
    .join("\n")
}

fn generate_setters_list() -> String {
  SETTERS
    .iter()
    .map(|(name, _)| format!("{name}: {name}.bind(wasm),"))
    .collect::<Vec<_>>()
    .join("\n")
}

fn generate_noop_callbacks(info: &BuildInfo) -> String {
  get_callbacks(info)
    .iter()
    .map(|(key, _)| format!("{}: noop,", key.replacen("CALLBACK_", "", 1).to_lowercase()))
    .collect::<Vec<_>>()
    .join("\n")
}

fn generate_simple_callbacks(info: &BuildInfo) -> String {
  get_callbacks(info)
    .iter()
    .map(|(key, value)| {
      let name = key.replacen("CALLBACK_", "", 1).to_lowercase();
      format!(
        r#"{name} (parser, at, len) {{
  collectSpan(spans, spanOverflow, maxSpans, parser, {value}, at, len)
}}"#
      )
    })
    .collect::<Vec<_>>()
    .join(",\n")
}

fn generate_runtime(info: &BuildInfo) -> Result<String, Box<dyn Error>> {
  let template = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../parser/wasm/src/template.js"))?;
  let version = &info.version;
  let mut output = String::new();

  // Placeholders occupy complete lines. Emit already formatted fragments using
  // the template's indentation, so packaging needs no JavaScript formatter.
  for line in template.lines() {
    let trimmed = line.trim_start();
    if let Some(id) = trimmed.strip_prefix("/* REPLACE: ").and_then(|s| s.strip_suffix(" */")) {
      let replacement = match id {
        "version" => {
          format!(
            r#"version: {{
  raw: '{}',
  major: {},
  minor: {},
  patch: {},
  prerelease: '{}'
}},"#,
            version.raw, version.major, version.minor, version.patch, version.prerelease
          )
        }
        "enums" => generate_enums(info),
        "enums:list" => generate_enums_lists(),
        "constants" => generate_constants(info),
        "getters" => generate_getters(),
        "setters" => generate_setters(),
        "getters:list" => generate_getters_list(),
        "setters:list" => generate_setters_list(),
        "callbacks:noop" => generate_noop_callbacks(info),
        "callbacks:simple" => generate_simple_callbacks(info),
        _ => {
          eprintln!("Unsupported placeholder type {id}");
          trimmed.to_owned()
        }
      };
      let indent = &line[..line.len() - trimmed.len()];
      for fragment in replacement.lines() {
        if !fragment.is_empty() {
          output.push_str(indent);
          output.push_str(fragment);
        }
        output.push('\n');
      }
    } else {
      // Each entry point supplies its own exports for the shared runtime.
      output.push_str(line.strip_prefix("export ").unwrap_or(line));
      output.push('\n');
    }
  }
  Ok(output)
}

fn generate_commonjs_package_json(package_json: &Value) -> Value {
  let mut cjs_package_json = package_json.clone();
  cjs_package_json["name"] = "@perseveranza-pets/milo-cjs".into();
  cjs_package_json["type"] = "commonjs".into();
  cjs_package_json
}

fn generate_variant(root_folder: &Path, variant: &str, commonjs: bool) -> Result<(), Box<dyn Error>> {
  let wasm_file = format!("{variant}.wasm");
  let source_folder = root_folder.join("src").join(variant);
  let wasm = STANDARD.encode(fs::read(root_folder.join("binary").join(&wasm_file))?);
  let runtime_import = if commonjs {
    "const { noop, setup: setupModule, simple: simpleModule } = require('../runtime.js')"
  } else {
    "import { noop, setup as setupModule, simple as simpleModule } from '../runtime.js'"
  };

  let unbundled_loader = if commonjs {
    format!(
      r#"const {{ readFileSync }} = require('node:fs')
const {{ join }} = require('node:path')
{runtime_import}

const wasmModule = new WebAssembly.Module(readFileSync(join(__dirname, '../../binary/{wasm_file}')))"#
    )
  } else {
    format!(
      r#"import {{ readFileSync }} from 'node:fs'
{runtime_import}

const wasmModule = new WebAssembly.Module(readFileSync(new URL('../../binary/{wasm_file}', import.meta.url)))"#
    )
  };
  let bundled_loader = if commonjs {
    format!(
      r#"const wasmModule = new WebAssembly.Module(
  Buffer.from(
    '{wasm}',
    'base64'
  )
)"#
    )
  } else {
    format!(
      r#"const wasmModule = new WebAssembly.Module(
  Uint8Array.from(
    globalThis.atob(
      '{wasm}'
    ),
    c => c.codePointAt(0)
  )
)"#
    )
  };

  let exports = if commonjs { "module.exports =" } else { "export" };
  let entry = format!(
    r#"function setup (env = {{}}) {{
  return setupModule(wasmModule, env)
}}

function simple (options = {{}}) {{
  return simpleModule(wasmModule, options)
}}

{exports} {{ wasmModule, noop, setup, simple }}
"#
  );
  let unbundled = format!(
    r#"{unbundled_loader}

{entry}"#
  );
  let bundled = format!(
    r#"{runtime_import}

{bundled_loader}

{entry}"#
  );
  fs::create_dir_all(&source_folder)?;
  fs::write(source_folder.join("index.js"), unbundled)?;
  fs::write(source_folder.join("bundle.js"), bundled)?;
  Ok(())
}

fn copy_directory(source: &Path, destination: &Path) -> Result<(), Box<dyn Error>> {
  fs::create_dir_all(destination)?;
  for entry in fs::read_dir(source)? {
    let entry = entry?;
    let target = destination.join(entry.file_name());
    if entry.file_type()?.is_dir() {
      copy_directory(&entry.path(), &target)?;
    } else {
      fs::copy(entry.path(), target)?;
    }
  }
  Ok(())
}

// TODO@PI: Generate TypeScript declarations.
fn main() -> Result<(), Box<dyn Error>> {
  let info = get_build_info()?;
  let profile = env::args().nth(1).ok_or("Usage: postbuild-wasm <profile>")?;
  let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
  // Open the package.json and update the version.
  let mut package_json: Value = serde_json::from_str(&fs::read_to_string(root.join("parser/wasm/src/package.json"))?)?;
  let profile_root = root.join("dist/wasm").join(&profile);
  let root_folder = profile_root.join("package");
  let cjs_root_folder = profile_root.join("package-cjs");
  package_json["version"] = info.version.raw.clone().into();
  let cjs_package_json = generate_commonjs_package_json(&package_json);

  let runtime = generate_runtime(&info)?;
  for (folder, commonjs) in [(&root_folder, false), (&cjs_root_folder, true)] {
    match fs::remove_dir_all(folder) {
      Ok(()) => {}
      Err(error) if error.kind() == ErrorKind::NotFound => {}
      Err(error) => return Err(error.into()),
    }
    copy_directory(&profile_root.join("binary"), &folder.join("binary"))?;

    let exports = if commonjs {
      "module.exports = { noop, setup: setupModule, simple: simpleModule }"
    } else {
      "export { noop, setupModule as setup, simpleModule as simple }"
    };
    fs::create_dir_all(folder.join("src"))?;
    let runtime_module = format!(
      r#"{runtime}
{exports}
"#
    );
    fs::write(folder.join("src/runtime.js"), runtime_module)?;

    for variant in ["simd", "no-simd"] {
      generate_variant(folder, variant, commonjs)?;
    }
  }

  fs::write(
    root_folder.join("package.json"),
    serde_json::to_string_pretty(&package_json)?,
  )?;
  fs::write(
    cjs_root_folder.join("package.json"),
    serde_json::to_string_pretty(&cjs_package_json)?,
  )?;
  // Copy other Markdown files from root.
  for name in ["CODE_OF_CONDUCT.md", "LICENSE.md", "README.md"] {
    fs::copy(root.join(name), root_folder.join(name))?;
    fs::copy(root.join(name), cjs_root_folder.join(name))?;
  }
  Ok(())
}
