import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const apiBase = "https://www.googleapis.com/drive/v3";
const rootFolderIds = (process.env.DRIVE_FOLDER_IDS ?? "")
  .split(",")
  .map((folderId) => folderId.trim())
  .filter(Boolean);
const accessToken = process.env.DRIVE_ACCESS_TOKEN;
const outputRoot = path.resolve("archive/google-drive");
const googleDocMimeType = "application/vnd.google-apps.document";
const googleFolderMimeType = "application/vnd.google-apps.folder";
const exportTypes = [
  {
    extension: "pdf",
    mimeType: "application/pdf",
  },
  {
    extension: "docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
];

function requireConfiguration() {
  if (rootFolderIds.length === 0) {
    throw new Error("The DRIVE_FOLDER_IDS repository variable is required.");
  }
  if (new Set(rootFolderIds).size !== rootFolderIds.length) {
    throw new Error("DRIVE_FOLDER_IDS must not contain duplicate folder IDs.");
  }
  if (!accessToken) {
    throw new Error("Google Drive authentication did not provide an access token.");
  }
}

function safeSegment(value) {
  const cleaned = value
    .normalize("NFC")
    .replace(/[<>:\"/\\|?*\u0000-\u001f]/g, "-")
    .trim()
    .replace(/[. ]+$/, "");
  return (cleaned && !/^\.+$/.test(cleaned) ? cleaned : "untitled").slice(
    0,
    100,
  );
}

function escapeQueryValue(value) {
  return value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}

async function driveRequest(url, { binary = false } = {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (response.ok) {
      return binary
        ? Buffer.from(await response.arrayBuffer())
        : response.json();
    }

    const detail = (await response.text()).slice(0, 500);
    if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 4) {
      throw new Error(`Google Drive API returned ${response.status}: ${detail}`);
    }

    const retryAfter = Number(response.headers.get("retry-after"));
    const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter * 1000
      : 1000 * 2 ** attempt;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  throw new Error("Google Drive API request exhausted its retry limit.");
}

async function getFolder(folderId) {
  const url = new URL(`${apiBase}/files/${encodeURIComponent(folderId)}`);
  url.searchParams.set("fields", "id,name,mimeType,trashed");
  return driveRequest(url);
}

async function listChildren(folderId) {
  const files = [];
  let pageToken;

  do {
    const url = new URL(`${apiBase}/files`);
    url.searchParams.set(
      "q",
      `'${escapeQueryValue(folderId)}' in parents and trashed = false`,
    );
    url.searchParams.set("fields", "nextPageToken,files(id,name,mimeType,modifiedTime)");
    url.searchParams.set("pageSize", "1000");
    url.searchParams.set("orderBy", "name");
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
    }

    const result = await driveRequest(url);
    files.push(...(result.files ?? []));
    pageToken = result.nextPageToken;
  } while (pageToken);

  return files;
}

async function exportDocument(fileId, mimeType) {
  const url = new URL(`${apiBase}/files/${encodeURIComponent(fileId)}/export`);
  url.searchParams.set("mimeType", mimeType);
  return driveRequest(url, { binary: true });
}

async function syncFolder(folderId, relativePath, visitedFolders, entries) {
  if (visitedFolders.has(folderId)) {
    throw new Error(`Drive folder cycle detected at folder ${folderId}.`);
  }
  visitedFolders.add(folderId);

  const children = await listChildren(folderId);
  for (const child of children) {
    if (child.mimeType === googleFolderMimeType) {
      const childPath = path.join(
        relativePath,
        `${safeSegment(child.name)}--${child.id.slice(0, 8)}`,
      );
      await syncFolder(child.id, childPath, visitedFolders, entries);
      continue;
    }

    if (child.mimeType !== googleDocMimeType) {
      continue;
    }

    const baseName = `${safeSegment(child.name)}--${child.id.slice(0, 8)}`;
    const targetDirectory = path.join(outputRoot, relativePath);
    await mkdir(targetDirectory, { recursive: true });

    for (const exportType of exportTypes) {
      const content = await exportDocument(child.id, exportType.mimeType);
      const relativeFile = path.join(
        relativePath,
        `${baseName}.${exportType.extension}`,
      );
      await writeFile(path.join(outputRoot, relativeFile), content);
    }

    entries.push({
      fileName: baseName,
      folder: relativePath || ".",
      modifiedTime: child.modifiedTime ?? "",
    });
  }
}

async function main() {
  requireConfiguration();

  const sourceFolders = await Promise.all(
    rootFolderIds.map(async (folderId, index) => ({
      folderId,
      sourceLabel: `account-${index + 1}`,
      folder: await getFolder(folderId),
    })),
  );
  for (const { folderId, sourceLabel, folder } of sourceFolders) {
    if (folder.trashed || folder.mimeType !== googleFolderMimeType) {
      throw new Error(
        `Drive source ${sourceLabel} (${folderId}) must be an accessible, non-trashed folder.`,
      );
    }
  }

  const entries = [];
  for (const { folderId, sourceLabel } of sourceFolders) {
    await syncFolder(folderId, sourceLabel, new Set(), entries);
  }

  const indexLines = [
    "# Google Drive archive",
    "",
    "Generated from the reviewed Drive folder. Google Docs are exported as PDF and DOCX.",
    "",
    "This sync adds or updates exports; it does not delete files removed from Drive.",
    "",
    "| Document | Folder | Last modified (UTC) |",
    "| --- | --- | --- |",
    ...entries
      .sort((left, right) =>
        `${left.folder}/${left.fileName}`.localeCompare(
          `${right.folder}/${right.fileName}`,
        ),
      )
      .map((entry) => {
        const documentPath = path.posix.join(entry.folder, entry.fileName);
        const encodedPath = documentPath
          .split("/")
          .map(encodeURIComponent)
          .join("/");
        const markdownTitle = entry.fileName
          .replaceAll("\\", "\\\\")
          .replaceAll("[", "\\[")
          .replaceAll("]", "\\]")
          .replaceAll("|", "\\|");
        const safeFolder = entry.folder.replaceAll("|", "\\|");
        return `| [${markdownTitle} PDF](./${encodedPath}.pdf) / [DOCX](./${encodedPath}.docx) | ${safeFolder} | ${entry.modifiedTime} |`;
      }),
    ...(entries.length === 0 ? ["| No Google Docs found | . | |"] : []),
    "",
  ];

  await mkdir(outputRoot, { recursive: true });
  await writeFile(
    path.join(outputRoot, "INDEX.md"),
    indexLines.join("\n"),
    "utf8",
  );
  console.log(`Exported ${entries.length} Google Docs.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
