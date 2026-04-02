/**
* extract_epub_covers.js
*
* Extracts cover images from all EPUB files in a folder and saves them
* as <sanitized_title>_cover.<ext> in an output directory.
*
* Usage:
*   node extract_epub_covers.js <epub_folder> [output_folder]
*
* Prerequisites:
*   npm install adm-zip
*/

const fs = require("fs");
const path = require("path");
const AdmZip = require("adm-zip");
const { DOMParser } = require("xmldom"); // built-in fallback via string parsing

// ─── helpers ────────────────────────────────────────────────────────────────

/** Replace any character that isn't a letter, digit, or hyphen with underscore,
*  then collapse consecutive underscores and trim leading/trailing ones. */
function sanitize(str) {
  return str
    .trim()
    .replace(/[^a-zA-Z0-9\-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Crude but dependency-free XML attribute extractor.
*  Returns the value of `attr` on the first tag whose text contains `marker`. */
function getAttr(xml, tagPattern, attr) {
  const re = new RegExp(`<${tagPattern}[^>]*${attr}="([^"]*)"`, "i");
  const m = xml.match(re);
  return m ? m[1] : null;
}

/** Find a tag by id anywhere in xml and return one of its attributes. */
function getAttrById(xml, id, attr) {
  // match any tag that has id="<id>" and the requested attribute
  const re = new RegExp(
    `<[^>]+\\sid="(?:${id})"[^>]*${attr}="([^"]*)"[^>]*>|` +
      `<[^>]+${attr}="([^"]*)"[^>]*\\sid="(?:${id})"[^>]*>`,
    "i"
  );
  const m = xml.match(re);
  return m ? m[1] || m[2] : null;
}

// ─── epub parsing ────────────────────────────────────────────────────────────

function extractCover(epubPath, outputDir) {
  let zip;
  try {
    zip = new AdmZip(epubPath);
  } catch (e) {
    console.error(`  ✗ Cannot open ZIP: ${e.message}`);
    return;
  }

  const entries = zip.getEntries();

  // 1. Locate the OPF file via META-INF/container.xml
  const containerEntry = entries.find(
    (e) => e.entryName.toLowerCase() === "meta-inf/container.xml"
  );
  if (!containerEntry) {
    console.error("  ✗ No META-INF/container.xml found");
    return;
  }

  const containerXml = containerEntry.getData().toString("utf8");
  const opfRelPath = getAttr(containerXml, "rootfile", "full-path");
  if (!opfRelPath) {
    console.error("  ✗ Cannot find OPF path in container.xml");
    return;
  }

  const opfEntry = entries.find(
    (e) => e.entryName.toLowerCase() === opfRelPath.toLowerCase()
  );
  if (!opfEntry) {
    console.error(`  ✗ OPF file not found at: ${opfRelPath}`);
    return;
  }

  const opfXml = opfEntry.getData().toString("utf8");
  const opfDir = path.posix.dirname(opfRelPath); // e.g. "OEBPS" or ""

  // 2. Extract book title
  const titleMatch = opfXml.match(/<dc:title[^>]*>([^<]+)<\/dc:title>/i);
  const title = titleMatch ? titleMatch[1].trim() : path.basename(epubPath, ".epub");
  const safeTitle = sanitize(title) || sanitize(path.basename(epubPath, ".epub"));

  // 3. Find cover image path — EPUB 2 and EPUB 3 approaches
  let coverHref = null;

  // EPUB 2: <meta name="cover" content="item-id" />
  const metaCoverMatch = opfXml.match(
    /<meta\s+name="cover"\s+content="([^"]+)"/i
  ) || opfXml.match(/<meta\s+content="([^"]+)"\s+name="cover"/i);

  if (metaCoverMatch) {
    const coverId = metaCoverMatch[1];
    // Find manifest item with that id
    const itemRe = new RegExp(
      `<item[^>]+id="${coverId}"[^>]+href="([^"]+)"`,
      "i"
    );
    const itemMatch = opfXml.match(itemRe);
    if (itemMatch) coverHref = itemMatch[1];
  }

  // EPUB 3: <item properties="cover-image" href="..." />
  if (!coverHref) {
    const propMatch = opfXml.match(
      /<item[^>]+properties="cover-image"[^>]+href="([^"]+)"/i
    ) || opfXml.match(/<item[^>]+href="([^"]+)"[^>]+properties="cover-image"/i);
    if (propMatch) coverHref = propMatch[1];
  }

  // Fallback: look for any manifest item whose href looks like a cover
  if (!coverHref) {
    const fallbackMatch = opfXml.match(
      /<item[^>]+href="([^"]*cover[^"]*\.(?:jpg|jpeg|png|gif|webp))"/i
    );
    if (fallbackMatch) coverHref = fallbackMatch[1];
  }

  if (!coverHref) {
    console.warn(`  ⚠ No cover image found for: ${title}`);
    return;
  }

  // 4. Resolve cover path inside the ZIP
  const coverRelPath = opfDir
    ? path.posix.join(opfDir, coverHref)
    : coverHref;

  const coverEntry = entries.find(
    (e) => e.entryName.toLowerCase() === coverRelPath.toLowerCase()
  );
  if (!coverEntry) {
    console.error(`  ✗ Cover entry not found in ZIP: ${coverRelPath}`);
    return;
  }

  // 5. Determine extension and write file
  const ext = path.extname(coverHref) || ".jpg";
  const outName = `${safeTitle}_cover${ext}`;
  const outPath = path.join(outputDir, outName);

  fs.writeFileSync(outPath, coverEntry.getData());
  console.log(`  ✓ ${outName}  (from "${title}")`);
}

// ─── main ────────────────────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log("Usage: node extract_epub_covers.js <epub_folder> [output_folder]");
    process.exit(1);
  }

  const epubDir = path.resolve(args[0]);
  const outputDir = path.resolve(args[1] || path.join(epubDir, "covers"));

  if (!fs.existsSync(epubDir)) {
    console.error(`Folder not found: ${epubDir}`);
    process.exit(1);
  }

  fs.mkdirSync(outputDir, { recursive: true });

  const files = fs.readdirSync(epubDir).filter((f) =>
    f.toLowerCase().endsWith(".epub")
  );

  if (files.length === 0) {
    console.log("No EPUB files found in:", epubDir);
    process.exit(0);
  }

  console.log(`Found ${files.length} EPUB file(s). Output → ${outputDir}\n`);

  let ok = 0, fail = 0;
  for (const file of files) {
    console.log(`📖 ${file}`);
    try {
      extractCover(path.join(epubDir, file), outputDir);
      ok++;
    } catch (e) {
      console.error(`  ✗ Unexpected error: ${e.message}`);
      fail++;
    }
  }

  console.log(`\nDone. ${ok} extracted, ${fail} failed.`);
}

main();
