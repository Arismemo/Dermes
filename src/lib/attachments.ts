import type { ComposerAttachment } from "../types.ts";
import { defaultTranslator, type Translator } from "./i18n.ts";

/** 超过这个大小的图片不收 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** 文本文件超过这个大小就不当上下文带 */
export const MAX_TEXT_BYTES = 200 * 1024;
/** 长边超过这个值就缩一道：识图够用，体积小一个量级 */
const IMAGE_MAX_SIDE = 1568;
/** 不用重新编码、原样带走的图片上限（截图和小动图） */
const KEEP_ORIGINAL_BYTES = 1_200_000;
/** 缩完还更大就再压一道 */
const IMAGE_DATAURL_LIMIT = 1_500_000;

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "rst", "adoc", "org",
  "json", "jsonl", "json5", "jsonc", "xml", "yaml", "yml", "toml", "ini", "cfg", "conf", "properties",
  "csv", "tsv", "log", "sql", "graphql", "gql", "proto", "thrift", "tf", "tfvars", "hcl",
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "vue", "svelte", "astro",
  "py", "pyi", "rb", "php", "java", "kt", "kts", "swift", "m", "mm", "h", "c", "cc", "cpp", "hpp",
  "cs", "go", "rs", "scala", "dart", "lua", "pl", "r", "jl", "zig", "nim", "ex", "exs", "erl", "clj",
  "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd",
  "html", "htm", "css", "scss", "less", "sass", "svg",
  "dockerfile", "makefile", "cmake", "gradle", "editorconfig", "gitignore", "npmrc", "prettierrc", "eslintrc",
]);

/** 密钥和私钥不往对话里带，哪怕是拖进来的 */
const SECRET_EXTENSIONS = new Set(["pem", "key", "p12", "pfx", "keystore"]);
const SECRET_NAMES = /^\.env($|\.(?!example$|sample$|template$))/;

export interface IngestOutcome {
  attachment?: ComposerAttachment;
  /** 没收下时说明原因 */
  skipped?: string;
}

function extensionOf(name: string): string {
  const base = name.split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function isSecretFile(file: File): boolean {
  const base = file.name.split("/").pop() ?? file.name;
  return SECRET_EXTENSIONS.has(extensionOf(base)) || SECRET_NAMES.test(base);
}

/**
 * SVG 按 XML 源码读，不当位图。
 * 没写宽高的 SVG 解码出来是 0×0，缩不出能用的图；模型读源码也比看位图更准。
 */
export function isSvgFile(file: File): boolean {
  return file.type === "image/svg+xml" || extensionOf(file.name) === "svg";
}

export function isTextFile(file: File): boolean {
  if (isSecretFile(file)) return false;
  return (
    isSvgFile(file) ||
    file.type.startsWith("text/") ||
    TEXT_EXTENSIONS.has(extensionOf(file.name))
  );
}

/**
 * 粘贴板里的文件。富文本混着图片复制、或者从别的应用截图时，
 * WebKit 常常不填 `files`，只在 `items` 里给：两处都要看，不然一部分图贴不进来。
 */
export function filesFromClipboard(
  data: DataTransfer | null | undefined
): File[] {
  const direct = Array.from(data?.files ?? []);
  if (direct.length > 0) return direct;
  return Array.from(data?.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("file_read_failed"));
    reader.readAsDataURL(file);
  });
}

async function decodeImage(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file);
    } catch {
      // 有些格式走不了这条路，换 Image 再试一次
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("image_decode_failed"));
    };
    image.src = url;
  });
}

/** 画到画布上再导出。透明的地方垫白，不然转成 JPEG 之后是黑的 */
function drawToJpeg(
  source: CanvasImageSource,
  width: number,
  height: number,
  quality: number
): string {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas_unavailable");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

async function shrinkImage(file: File): Promise<string> {
  const decoded = await decodeImage(file);
  try {
    const { width, height } = decoded;
    // 尺寸为 0 或不是有限数时缩不出图：0×0 会画出一块空白的 1×1，NaN 会把画布尺寸弄坏
    if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height)) {
      throw new Error("invalid_image_dimensions");
    }
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(width, height));
    const lossless = file.type === "image/png" || file.type === "image/gif";
    if (scale === 1 && lossless && file.size <= KEEP_ORIGINAL_BYTES) {
      return await readAsDataUrl(file);
    }
    let dataUrl = drawToJpeg(decoded, width * scale, height * scale, 0.86);
    if (dataUrl.length > IMAGE_DATAURL_LIMIT) {
      const again = Math.sqrt(IMAGE_DATAURL_LIMIT / dataUrl.length) * 0.95;
      dataUrl = drawToJpeg(
        decoded,
        width * scale * again,
        height * scale * again,
        0.72
      );
    }
    return dataUrl;
  } finally {
    if (decoded instanceof ImageBitmap) decoded.close();
  }
}

/**
 * 把贴进来或拖进来的文件变成输入框里的一条附件。
 * 图片压成缩略图；代码和文本（SVG 也算）读成文字；其余的说明为什么不收。
 */
export async function fileToAttachment(
  file: File,
  t: Translator = defaultTranslator,
): Promise<IngestOutcome> {
  if (!isSvgFile(file) && file.type.startsWith("image/")) {
    if (file.size > MAX_IMAGE_BYTES) {
      return { skipped: t("attachment.imageTooLarge", { name: file.name }) };
    }
    try {
      return {
        attachment: {
          id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          kind: "image",
          name: file.name || t("attachment.defaultImageName"),
          dataUrl: await shrinkImage(file),
        },
      };
    } catch {
      return { skipped: t("attachment.imageDecodeFailed", { name: file.name }) };
    }
  }
  if (isSecretFile(file)) {
    return { skipped: t("attachment.secretSkipped", { name: file.name }) };
  }
  if (isTextFile(file)) {
    if (file.size > MAX_TEXT_BYTES) {
      return { skipped: t("attachment.textTooLarge", { name: file.name }) };
    }
    const textContent = await file.text();
    if (textContent.includes("\0")) {
      return { skipped: t("attachment.binarySkipped", { name: file.name }) };
    }
    return {
      attachment: {
        id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        kind: "text",
        name: file.name.split("/").pop() || file.name,
        textContent,
      },
    };
  }
  return {
    skipped: t("attachment.unsupportedType", { name: file.name }),
  };
}

function escapeName(name: string): string {
  return name.replace(/[&<>"]/g, (ch) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] ?? ch
  );
}

/** 文本附件的内容跟在正文后面，每份文件包一层带文件名的标签 */
export function buildPrompt(text: string, attachments: ComposerAttachment[]): string {
  const files = attachments.filter((item) => item.kind !== "image");
  let pasted = 0;
  if (files.length === 0) return text;
  const blocks = files.map(
    (file) => file.kind === "pasted"
      ? `<pasted_text index="${++pasted}" lines="${file.lineCount}">\n${file.textContent}\n</pasted_text>`
      : `<attached_file name="${escapeName(file.name)}">\n${file.textContent ?? ""}\n</attached_file>`
  );
  return [text.trim(), ...blocks].join("\n\n");
}

export function imagesOf(
  attachments: ComposerAttachment[]
): { name: string; dataUrl: string }[] {
  return attachments.flatMap((item) =>
    item.kind === "image" && item.dataUrl
      ? [{ name: item.name, dataUrl: item.dataUrl }]
      : []
  );
}
