/*
 * Narrow AWT-only derivative of OFDRW 2.4.0 FontLoader.java (Apache-2.0).
 * The upstream class combines AWT and iText PDF font loading. This component
 * supports only ImageExporter, so it keeps embedded/system TrueType handling
 * and removes every iText type from the runtime linkage surface.
 */
package org.ofdrw.converter;

import java.awt.Font;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Stream;
import org.ofdrw.converter.font.FontWrapper;
import org.ofdrw.converter.font.MemoryTTFDataStream;
import org.ofdrw.converter.font.TTFDataStream;
import org.ofdrw.converter.font.TrueTypeCollection;
import org.ofdrw.converter.font.TrueTypeFont;
import org.ofdrw.core.basicType.ST_Loc;
import org.ofdrw.core.text.font.CT_Font;
import org.ofdrw.reader.ResourceLocator;

public final class FontLoader {
  private static volatile FontLoader instance;
  private final Map<String, Path> systemFonts = new ConcurrentHashMap<>();
  private final Set<String> substitutions = ConcurrentHashMap.newKeySet();
  private static final String CJK_PROBE = "中文审计金额日期";
  private TrueTypeFont defaultFont;
  private boolean readableChineseDefault;

  private FontLoader() {
    initialize();
  }

  public static FontLoader getInstance() {
    FontLoader current = instance;
    if (current != null) return current;
    synchronized (FontLoader.class) {
      if (instance == null) instance = new FontLoader();
      return instance;
    }
  }

  public TrueTypeFont loadDefaultFont() {
    return defaultFont;
  }

  public FontWrapper<TrueTypeFont> loadFontSimilar(ResourceLocator locator, CT_Font descriptor) {
    if (descriptor == null) return new FontWrapper<>(defaultFont, true);
    TrueTypeFont selected = null;
    try {
      ST_Loc embedded = descriptor.getFontFile();
      if (embedded != null) selected = parse(locator.getFile(embedded), descriptor.getFontName());
    } catch (Exception ignored) {
      selected = null;
    }
    boolean replaced = selected == null;
    if (selected == null) {
      Path path = lookup(descriptor.getFontName(), descriptor.getFamilyName());
      if (path != null) selected = parseQuietly(path, descriptor.getFontName());
    }
    if (selected == null) {
      Path substitute = lookupChineseFamily(descriptor.getFontName(), descriptor.getFamilyName());
      if (substitute != null) selected = parseQuietly(substitute, null);
      if (selected == null) {
        String names = normalize(descriptor.getFontName()) + normalize(descriptor.getFamilyName());
        if (!readableChineseDefault && (names.contains("gbk") || names.contains("gb2312")
            || names.codePoints().anyMatch(c -> c >= 0x3400 && c <= 0x9fff)))
          throw new IllegalArgumentException("OFD Chinese font has no readable installed substitute: " + descriptor.getFontName());
        selected = defaultFont;
      }
      String substitution = descriptor.getFontName() + " -> " + selected.fontFamily;
      if (substitutions.add(substitution)) System.err.println("OFD font substitution: " + substitution);
    }
    return new FontWrapper<>(selected, replaced);
  }

  private void initialize() {
    for (Path directory : fontDirectories()) scan(directory);
    Path cjkDefault = readableChineseFont("SimSun", "宋体", "Microsoft YaHei", "微软雅黑", "SimHei", "黑体");
    if (cjkDefault != null) {
      defaultFont = parseQuietly(cjkDefault, null);
      readableChineseDefault = defaultFont != null;
    }
    for (Path path : systemFonts.values().stream().distinct().sorted().toList()) {
      if (defaultFont != null) break;
      TrueTypeFont candidate = parseQuietly(path, null);
      if (candidate != null) {
        defaultFont = candidate;
        break;
      }
    }
    if (defaultFont == null) throw new IllegalArgumentException("system has no usable TrueType font");
  }

  private void scan(Path directory) {
    if (!Files.isDirectory(directory)) return;
    try (Stream<Path> paths = Files.walk(directory)) {
      paths.filter(Files::isRegularFile).filter(FontLoader::isFont).sorted().forEach(this::register);
    } catch (IOException ignored) {
      // An unreadable optional system font directory must not hide readable ones.
    }
  }

  private void register(Path path) {
    String filename = path.getFileName().toString();
    systemFonts.putIfAbsent(normalize(filename.substring(0, filename.lastIndexOf('.'))), path);
    try {
      Font font = Font.createFont(Font.TRUETYPE_FONT, path.toFile());
      for (Locale locale : new Locale[]{Locale.ROOT, Locale.CHINA, Locale.ENGLISH}) {
        systemFonts.putIfAbsent(normalize(font.getFamily(locale)), path);
        systemFonts.putIfAbsent(normalize(font.getFontName(locale)), path);
      }
    } catch (Exception ignored) {
      // Collections and uncommon OpenType variants are still eligible as a
      // deterministic fallback through the filename registration above.
    }
  }

  private Path lookup(String fontName, String familyName) {
    Path exact = systemFonts.get(normalize(fontName));
    if (exact != null) return exact;
    return systemFonts.get(normalize(familyName));
  }

  private Path lookupChineseFamily(String fontName, String familyName) {
    String names = normalize(fontName) + " " + normalize(familyName);
    // 仿宋 precedes 宋; use installed equivalents without redistributing fonts.
    if (names.contains("仿宋") || names.contains("fangsong"))
      return readableChineseFont("FangSong", "仿宋", "SimSun", "宋体");
    if (names.contains("楷") || names.contains("kaiti"))
      return readableChineseFont("KaiTi", "楷体", "SimSun", "宋体");
    if (names.contains("黑") || names.contains("simhei"))
      return readableChineseFont("SimHei", "黑体", "Microsoft YaHei", "微软雅黑", "SimSun", "宋体");
    if (names.contains("宋") || names.contains("simsun"))
      return readableChineseFont("SimSun", "宋体", "Microsoft YaHei", "微软雅黑");
    return null;
  }

  private Path readableChineseFont(String... names) {
    for (String name : names) {
      Path path = lookup(name, null);
      if (path == null) continue;
      try {
        Font awt = Font.createFont(Font.TRUETYPE_FONT, path.toFile());
        if (awt.canDisplayUpTo(CJK_PROBE) == -1 && parseQuietly(path, name) != null) return path;
      } catch (Exception ignored) {
        // Try another installed font. Missing fonts remain technical failures.
      }
    }
    return null;
  }

  private static TrueTypeFont parseQuietly(Path path, String requestedName) {
    try {
      return parse(path, requestedName);
    } catch (Exception ignored) {
      return null;
    }
  }

  private static TrueTypeFont parse(Path path, String requestedName) throws IOException {
    String filename = path.getFileName().toString().toLowerCase(Locale.ROOT);
    TTFDataStream stream = new MemoryTTFDataStream(new FileInputStream(path.toFile()));
    if (!filename.endsWith(".ttc")) return new TrueTypeFont().parse(stream);
    TrueTypeCollection collection = new TrueTypeCollection().parse(stream);
    TrueTypeFont fallback = collection.getFontAtIndex(0);
    if (requestedName == null || requestedName.isBlank()) return fallback;
    String expected = normalize(requestedName);
    for (int index = 0; index < collection.getNumFonts(); index++) {
      TrueTypeFont candidate = collection.getFontAtIndex(index);
      if (normalize(candidate.psName).equals(expected) || normalize(candidate.fontFamily).equals(expected)) return candidate;
    }
    return fallback;
  }

  private static boolean isFont(Path path) {
    String name = path.getFileName().toString().toLowerCase(Locale.ROOT);
    return name.endsWith(".ttf") || name.endsWith(".otf") || name.endsWith(".ttc");
  }

  private static String normalize(String value) {
    return value == null ? "" : value.trim().toLowerCase(Locale.ROOT).replace(" ", "");
  }

  private static Path[] fontDirectories() {
    String userHome = System.getProperty("user.home", "");
    String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
    if (os.contains("mac")) return new Path[]{Path.of("/System/Library/Fonts"), Path.of("/Library/Fonts"), Path.of(userHome, "Library/Fonts")};
    if (os.contains("win")) return new Path[]{Path.of(System.getenv().getOrDefault("WINDIR", "C:/Windows"), "Fonts")};
    return new Path[]{Path.of("/usr/share/fonts"), Path.of("/usr/local/share/fonts"), Path.of(userHome, ".fonts")};
  }
}
