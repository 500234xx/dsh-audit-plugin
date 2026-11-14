package cn.dsh.audit.ofd;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashSet;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.ofdrw.core.basicStructure.pageObj.layer.CT_Layer;
import org.ofdrw.core.basicStructure.pageObj.layer.PageBlockType;
import org.ofdrw.core.basicStructure.pageObj.layer.block.CT_PageBlock;
import org.ofdrw.core.basicStructure.pageObj.layer.block.TextObject;
import org.ofdrw.converter.export.ImageExporter;
import org.ofdrw.core.basicType.ST_Box;
import org.ofdrw.core.signatures.appearance.StampAnnot;
import org.ofdrw.reader.ContentExtractor;
import org.ofdrw.reader.OFDReader;
import org.ofdrw.reader.model.StampAnnotEntity;

/** Narrow OFDRW process boundary. Output names are generated here, never from document data. */
public final class RenderMain {
  private static final long MAX_INPUT_BYTES = 512L * 1024L * 1024L;
  private static final int MAX_PAGES = 1000;
  private static final long ABSOLUTE_MAX_PIXELS = 2_000_000_000L;
  private static final int ABSOLUTE_MAX_DIMENSION = 10_000;
  private static final double DEFAULT_PIXELS_PER_MILLIMETRE = 6.0d;

  private RenderMain() {}

  public static void main(String[] args) throws Exception {
    if (args.length != 5 && args.length != 6) throw new IllegalArgumentException("usage: RenderMain <input.ofd> <output-dir> <max-pages> <max-pixels> <max-dimension> [page]");
    int requestedPage = args.length == 6 ? positiveInt(args[5], "page", MAX_PAGES) : 0;
    Path input = Path.of(args[0]).toAbsolutePath().normalize();
    Path output = Path.of(args[1]).toAbsolutePath().normalize();
    int requestedMaxPages = positiveInt(args[2], "max-pages", MAX_PAGES);
    long requestedMaxPixels = positiveLong(args[3], "max-pixels", ABSOLUTE_MAX_PIXELS);
    int requestedMaxDimension = positiveInt(args[4], "max-dimension", ABSOLUTE_MAX_DIMENSION);
    if (Files.isSymbolicLink(input) || !Files.isRegularFile(input, LinkOption.NOFOLLOW_LINKS)) throw new IllegalArgumentException("input must be a regular non-symlink file");
    long bytes = Files.size(input);
    if (bytes < 1 || bytes > MAX_INPUT_BYTES) throw new IllegalArgumentException("input exceeds byte limit");
    Files.createDirectories(output);
    Path images = output.resolve("images");
    Files.createDirectories(images);
    OFDReader.setZipFileMaxSize(MAX_INPUT_BYTES);

    List<ST_Box> pageSizes = new ArrayList<>();
    List<Boolean> visualPages = new ArrayList<>();
    int pages;
    try (OFDReader reader = new OFDReader(input)) {
      pages = reader.getNumberOfPages();
      if (pages < 1 || pages > requestedMaxPages) throw new IllegalArgumentException("page count exceeds limit");
      if (requestedPage > pages) throw new IllegalArgumentException("page out of range");
      Files.writeString(output.resolve("page-count.txt"), Integer.toString(pages), StandardCharsets.UTF_8);
      Set<String> stampPageIds = stampPageIds(reader);
      for (int index = 0; index < pages; index++) pageSizes.add(reader.getPageSize(index + 1));
      ContentExtractor extractor = new ContentExtractor(reader);
      for (int index = 0; index < pages; index++) {
        if (requestedPage != 0 && index != requestedPage - 1) { visualPages.add(false); continue; }
        Path textPath = output.resolve("page-" + index + ".txt");
        Files.writeString(textPath, String.join(System.lineSeparator(), extractor.getPageContent(index + 1)), StandardCharsets.UTF_8, StandardOpenOption.CREATE_NEW);
        visualPages.add(hasVisualContent(reader, index + 1, stampPageIds));
      }
    }

    double pixelsPerMillimetre = boundedPixelsPerMillimetre(requestedPage == 0 ? pageSizes : List.of(pageSizes.get(requestedPage - 1)), requestedMaxPixels, requestedMaxDimension);
    List<Path> imagePaths;
    try (ImageExporter exporter = new ImageExporter(input, images, "PNG", pixelsPerMillimetre)) {
      if (requestedPage == 0) { for (int index = 0; index < pages; index++) exporter.export(index); }
      else exporter.export(requestedPage - 1);
      imagePaths = List.copyOf(exporter.getImgFilePaths());
    }
    if (imagePaths.size() != (requestedPage == 0 ? pages : 1)) throw new IllegalStateException("image page count mismatch");

    Path manifest = output.resolve("pages.tsv");
    Files.deleteIfExists(manifest);
    for (int index = 0; index < pages; index++) {
      if (requestedPage != 0 && index != requestedPage - 1) continue;
      String textName = "page-" + index + ".txt";
      ST_Box size = pageSizes.get(index);
      String imageName = imagePaths.get(requestedPage == 0 ? index : 0).getFileName().toString();
      String line = index + "\t" + size.getWidth() + "\t" + size.getHeight() + "\t" + imageName + "\t" + textName + "\t" + (visualPages.get(index) ? "1" : "0") + "\n";
      Files.writeString(manifest, line, StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
    }
  }

  /**
   * Detect source-page visual content from OFDRW's page model, not from the
   * PNG generated by ImageExporter. Text-only pages stay eligible for the
   * deterministic native-text path; image/path/composite blocks and stamp
   * annotations require visual confirmation.
   */
  private static boolean hasVisualContent(OFDReader reader, int pageNumber, Set<String> stampPageIds) {
    if (stampPageIds.contains(reader.getPageObjectId(pageNumber).toString())) return true;
    for (CT_Layer layer : reader.getPageInfo(pageNumber).getAllLayer()) {
      if (containsNonTextBlock(layer.getPageBlocks())) return true;
    }
    return false;
  }

  private static boolean containsNonTextBlock(List<PageBlockType> blocks) {
    for (PageBlockType block : blocks) {
      if (block instanceof TextObject) continue;
      if (block instanceof CT_PageBlock nested) {
        if (containsNonTextBlock(nested.getPageBlocks())) return true;
        continue;
      }
      return true;
    }
    return false;
  }

  private static Set<String> stampPageIds(OFDReader reader) {
    Set<String> pageIds = new HashSet<>();
    for (StampAnnotEntity entity : reader.getStampAnnots()) {
      for (StampAnnot stamp : entity.getStampAnnots()) {
        if (stamp == null || stamp.getPageRef() == null || stamp.getPageRef().getRefId() == null) continue;
        pageIds.add(stamp.getPageRef().getRefId().toString());
      }
    }
    return pageIds;
  }

  private static double boundedPixelsPerMillimetre(List<ST_Box> pageSizes, long maxPixels, int maxDimension) {
    double totalArea = 0.0d;
    double longestSide = 0.0d;
    for (ST_Box size : pageSizes) {
      if (size == null || size.getWidth() <= 0 || size.getHeight() <= 0) throw new IllegalArgumentException("page dimensions are invalid");
      totalArea += size.getWidth() * size.getHeight();
      longestSide = Math.max(longestSide, Math.max(size.getWidth(), size.getHeight()));
    }
    if (!Double.isFinite(totalArea) || totalArea <= 0 || !Double.isFinite(longestSide) || longestSide <= 0) throw new IllegalArgumentException("page dimensions are invalid");
    double byPixels = Math.sqrt(maxPixels / totalArea) * 0.98d;
    double byDimension = maxDimension / longestSide;
    double result = Math.min(DEFAULT_PIXELS_PER_MILLIMETRE, Math.min(byPixels, byDimension));
    if (!Double.isFinite(result) || result < 0.5d) throw new IllegalArgumentException("document cannot be rendered inside pixel limits");
    return result;
  }

  private static int positiveInt(String raw, String label, int maximum) {
    try {
      int value = Integer.parseInt(raw);
      if (value < 1 || value > maximum) throw new IllegalArgumentException(label + " exceeds hard limit");
      return value;
    } catch (NumberFormatException error) {
      throw new IllegalArgumentException(label + " must be an integer", error);
    }
  }

  private static long positiveLong(String raw, String label, long maximum) {
    try {
      long value = Long.parseLong(raw);
      if (value < 1 || value > maximum) throw new IllegalArgumentException(label + " exceeds hard limit");
      return value;
    } catch (NumberFormatException error) {
      throw new IllegalArgumentException(label + " must be an integer", error);
    }
  }
}
