package cn.dsh.audit.ofd;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import org.ofdrw.reader.ContentExtractor;
import org.ofdrw.reader.OFDReader;

/** Native text locator only. Uses the shaded existing OFDRW jar; never renders images. */
public final class SearchMain {
  private static final long MAX_BYTES = 512L * 1024L * 1024L;
  private SearchMain() {}
  public static void main(String[] args) throws Exception {
    if (args.length != 5) throw new IllegalArgumentException("usage: SearchMain <input.ofd> <output.tsv> <query.txt> <first-page> <page-limit>");
    Path input = Path.of(args[0]), output = Path.of(args[1]);
    if (Files.isSymbolicLink(input) || !Files.isRegularFile(input, LinkOption.NOFOLLOW_LINKS) || Files.size(input) < 1 || Files.size(input) > MAX_BYTES) throw new IllegalArgumentException("regular bounded OFD required");
    String query = Files.readString(Path.of(args[2]), StandardCharsets.UTF_8);
    if (query.isBlank() || query.length() > 1000) throw new IllegalArgumentException("bounded nonblank query required");
    int first = Integer.parseInt(args[3]), limit = Integer.parseInt(args[4]);
    if (first < 1 || limit < 1 || limit > 100) throw new IllegalArgumentException("bounded physical page range required");
    OFDReader.setZipFileMaxSize(MAX_BYTES);
    try (OFDReader reader = new OFDReader(input)) {
      int pages = reader.getNumberOfPages();
      if (pages < 1 || pages > 1000 || first > pages) throw new IllegalArgumentException("physical page range out of bounds");
      int last = Math.min(pages, first + limit - 1);
      ContentExtractor extractor = new ContentExtractor(reader);
      List<String> rows = new ArrayList<>(); rows.add("pageCount\t" + pages);
      for (int page = first; page <= last; page++) {
        if (Thread.currentThread().isInterrupted()) throw new InterruptedException("cancelled");
        String raw = String.join(System.lineSeparator(), extractor.getPageContent(page));
        String snippet = locate(raw, query);
        rows.add(page + "\t" + (snippet == null ? "0" : "1") + "\t" + (onlyWhitespace(raw) ? "0" : "1") + "\t"
            + (snippet == null ? "" : Base64.getEncoder().encodeToString(snippet.getBytes(StandardCharsets.UTF_8))));
      }
      Files.writeString(output, String.join("\n", rows) + "\n", StandardCharsets.UTF_8, StandardOpenOption.CREATE_NEW);
    }
  }
  private static boolean whitespace(char c) { return Character.isWhitespace(c) || Character.isSpaceChar(c) || c == '\uFEFF'; }
  private static boolean onlyWhitespace(String value) { for (int i = 0; i < value.length(); i++) if (!whitespace(value.charAt(i))) return false; return true; }
  private static String locate(String raw, String query) {
    StringBuilder normalized = new StringBuilder(), needle = new StringBuilder();
    List<Integer> positions = new ArrayList<>();
    for (int i = 0; i < raw.length(); i++) {
      char c = raw.charAt(i); if (whitespace(c)) continue;
      String part = String.valueOf(c).toLowerCase(Locale.ROOT).replace('ς', 'σ'); normalized.append(part);
      for (int j = 0; j < part.length(); j++) positions.add(i);
    }
    for (int i = 0; i < query.length(); i++) if (!whitespace(query.charAt(i))) needle.append(String.valueOf(query.charAt(i)).toLowerCase(Locale.ROOT).replace('ς', 'σ'));
    int at = normalized.indexOf(needle.toString()); if (needle.length() == 0 || at < 0) return null;
    int start = Math.max(0, positions.get(at) - 60);
    return raw.substring(start, Math.min(raw.length(), start + 300));
  }
}
