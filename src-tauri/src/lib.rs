use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppSettings {
    system_prompt: String,
    temperature: f32,
    providers: serde_json::Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InputAttachment {
    id: String,
    name: String,
    mime_type: String,
    size: usize,
    kind: String,
    text_content: Option<String>,
    base64_data: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InputMessage {
    role: String,
    content: String,
    attachments: Option<Vec<InputAttachment>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChatRequest {
    provider: String,
    api_key: String,
    model: String,
    base_url: Option<String>,
    system_prompt: Option<String>,
    temperature: Option<f32>,
    messages: Vec<InputMessage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatResponse {
    content: String,
    provider: String,
    model: String,
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let base_dir = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Не удалось определить каталог настроек: {error}"))?;

    fs::create_dir_all(&base_dir)
        .map_err(|error| format!("Не удалось создать каталог настроек: {error}"))?;

    Ok(base_dir.join("settings.json"))
}

#[tauri::command]
fn load_settings(app: AppHandle, default_settings: AppSettings) -> Result<AppSettings, String> {
    let path = settings_path(&app)?;
    if !path.exists() {
        return Ok(default_settings);
    }

    let raw = fs::read_to_string(path).map_err(|error| format!("Не удалось прочитать настройки: {error}"))?;
    serde_json::from_str(&raw).map_err(|error| format!("Не удалось разобрать настройки: {error}"))
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: AppSettings) -> Result<(), String> {
    let path = settings_path(&app)?;
    let raw =
        serde_json::to_string_pretty(&settings).map_err(|error| format!("Не удалось сериализовать настройки: {error}"))?;

    fs::write(path, raw).map_err(|error| format!("Не удалось записать настройки: {error}"))
}

fn provider_base_url(provider: &str, base_url: Option<&str>) -> String {
    if let Some(custom) = base_url.filter(|value| !value.trim().is_empty()) {
        return custom.trim_end_matches('/').to_string();
    }

    match provider {
        "openai" => "https://api.openai.com".to_string(),
        "openrouter" => "https://openrouter.ai/api".to_string(),
        "deepseek" => "https://api.deepseek.com".to_string(),
        "anthropic" => "https://api.anthropic.com".to_string(),
        "gemini" => "https://generativelanguage.googleapis.com".to_string(),
        _ => "https://openrouter.ai/api".to_string(),
    }
}

fn message_text_with_attachments(message: &InputMessage) -> String {
    let attachment_text = message
        .attachments
        .as_ref()
        .map(|attachments| {
            attachments
                .iter()
                .map(|attachment| {
                    if let Some(text) = attachment.text_content.as_ref().filter(|value| !value.trim().is_empty()) {
                        format!(
                            "Attached file: {}\nType: {}\nSize: {}\nContent:\n{}",
                            attachment.name, attachment.mime_type, attachment.size, text
                        )
                    } else {
                        format!(
                            "Attached file: {}\nType: {}\nSize: {}\nContent: [binary file attached by user]",
                            attachment.name, attachment.mime_type, attachment.size
                        )
                    }
                })
                .collect::<Vec<_>>()
                .join("\n\n")
        })
        .unwrap_or_default();

    if attachment_text.is_empty() {
        return message.content.clone();
    }

    if message.content.trim().is_empty() {
        attachment_text
    } else {
        format!("{}\n\n{}", message.content, attachment_text)
    }
}

async fn send_openai_compatible(request: &ChatRequest) -> Result<ChatResponse, String> {
    let endpoint = format!(
        "{}/v1/chat/completions",
        provider_base_url(&request.provider, request.base_url.as_deref())
    );

    let mut messages = Vec::new();
    if let Some(system_prompt) = request.system_prompt.as_ref().filter(|value| !value.trim().is_empty()) {
        messages.push(json!({
            "role": "system",
            "content": system_prompt
        }));
    }

    messages.extend(
        request
            .messages
            .iter()
            .map(|message| {
                let mut content = vec![json!({
                    "type": "text",
                    "text": message_text_with_attachments(message)
                })];

                if let Some(attachments) = message.attachments.as_ref() {
                    content.extend(attachments.iter().filter_map(|attachment| {
                        attachment.base64_data.as_ref().map(|data| {
                            json!({
                                "type": "image_url",
                                "image_url": {
                                    "url": format!("data:{};base64,{}", attachment.mime_type, data)
                                }
                            })
                        })
                    }));
                }

                json!({ "role": message.role, "content": content })
            }),
    );

    let payload = json!({
        "model": request.model,
        "messages": messages,
        "temperature": request.temperature.unwrap_or(0.7)
    });

    let response = reqwest::Client::new()
        .post(endpoint)
        .bearer_auth(&request.api_key)
        .header(CONTENT_TYPE, "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|error| format!("Ошибка сети: {error}"))?;

    let status = response.status();
    let body: Value = response
        .json()
        .await
        .map_err(|error| format!("Не удалось прочитать ответ провайдера: {error}"))?;

    if !status.is_success() {
        let message = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .or_else(|| body.pointer("/message").and_then(Value::as_str))
            .unwrap_or("Провайдер вернул ошибку");
        return Err(format!("{status}: {message}"));
    }

    let content = body
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .ok_or_else(|| "Пустой ответ от модели".to_string())?;

    Ok(ChatResponse {
        content: content.to_string(),
        provider: request.provider.clone(),
        model: request.model.clone(),
    })
}

async fn send_anthropic(request: &ChatRequest) -> Result<ChatResponse, String> {
    let endpoint = format!(
        "{}/v1/messages",
        provider_base_url(&request.provider, request.base_url.as_deref())
    );

    let mut headers = HeaderMap::new();
    headers.insert("x-api-key", HeaderValue::from_str(&request.api_key).map_err(|error| error.to_string())?);
    headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));

    let payload = json!({
        "model": request.model,
        "max_tokens": 4096,
        "temperature": request.temperature.unwrap_or(0.7),
        "system": request.system_prompt.clone().unwrap_or_default(),
        "messages": request.messages.iter().filter(|message| message.role != "system").map(|message| {
            let mut content = vec![json!({
                "type": "text",
                "text": message_text_with_attachments(message)
            })];

            if let Some(attachments) = message.attachments.as_ref() {
                content.extend(attachments.iter().filter_map(|attachment| {
                    attachment.base64_data.as_ref().map(|data| {
                        json!({
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": attachment.mime_type,
                                "data": data
                            }
                        })
                    })
                }));
            }

            json!({
                "role": if message.role == "assistant" { "assistant" } else { "user" },
                "content": content
            })
        }).collect::<Vec<_>>()
    });

    let response = reqwest::Client::new()
        .post(endpoint)
        .headers(headers)
        .json(&payload)
        .send()
        .await
        .map_err(|error| format!("Ошибка сети: {error}"))?;

    let status = response.status();
    let body: Value = response
        .json()
        .await
        .map_err(|error| format!("Не удалось прочитать ответ Anthropic: {error}"))?;

    if !status.is_success() {
        let message = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Anthropic вернул ошибку");
        return Err(format!("{status}: {message}"));
    }

    let content = body
        .pointer("/content/0/text")
        .and_then(Value::as_str)
        .ok_or_else(|| "Пустой ответ от Anthropic".to_string())?;

    Ok(ChatResponse {
        content: content.to_string(),
        provider: request.provider.clone(),
        model: request.model.clone(),
    })
}

async fn send_gemini(request: &ChatRequest) -> Result<ChatResponse, String> {
    let endpoint = format!(
        "{}/v1beta/models/{}:generateContent?key={}",
        provider_base_url(&request.provider, request.base_url.as_deref()),
        request.model,
        request.api_key
    );

    let payload = json!({
        "systemInstruction": {
            "parts": [
                {
                    "text": request.system_prompt.clone().unwrap_or_default()
                }
            ]
        },
        "generationConfig": {
            "temperature": request.temperature.unwrap_or(0.7)
        },
        "contents": request.messages.iter().filter(|message| message.role != "system").map(|message| {
            let mut parts = vec![json!({
                "text": message_text_with_attachments(message)
            })];

            if let Some(attachments) = message.attachments.as_ref() {
                parts.extend(attachments.iter().filter_map(|attachment| {
                    attachment.base64_data.as_ref().map(|data| {
                        json!({
                            "inline_data": {
                                "mime_type": attachment.mime_type,
                                "data": data
                            }
                        })
                    })
                }));
            }

            json!({
                "role": if message.role == "assistant" { "model" } else { "user" },
                "parts": parts
            })
        }).collect::<Vec<_>>()
    });

    let response = reqwest::Client::new()
        .post(endpoint)
        .header(CONTENT_TYPE, "application/json")
        .json(&payload)
        .send()
        .await
        .map_err(|error| format!("Ошибка сети: {error}"))?;

    let status = response.status();
    let body: Value = response
        .json()
        .await
        .map_err(|error| format!("Не удалось прочитать ответ Gemini: {error}"))?;

    if !status.is_success() {
        let message = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Gemini вернул ошибку");
        return Err(format!("{status}: {message}"));
    }

    let content = body
        .pointer("/candidates/0/content/parts/0/text")
        .and_then(Value::as_str)
        .ok_or_else(|| "Пустой ответ от Gemini".to_string())?;

    Ok(ChatResponse {
        content: content.to_string(),
        provider: request.provider.clone(),
        model: request.model.clone(),
    })
}

#[tauri::command]
async fn send_chat(request: ChatRequest) -> Result<ChatResponse, String> {
    if request.api_key.trim().is_empty() {
        return Err("API-ключ пустой".to_string());
    }

    match request.provider.as_str() {
        "anthropic" => send_anthropic(&request).await,
        "gemini" => send_gemini(&request).await,
        "openai" | "openrouter" | "deepseek" | "custom-openai" => send_openai_compatible(&request).await,
        _ => Err("Неподдерживаемый провайдер".to_string()),
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())
        .invoke_handler(tauri::generate_handler![load_settings, save_settings, send_chat])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
