package cn.dsh.audit.ofd;

import java.nio.file.Files;
import java.nio.file.Path;
import org.ofdrw.layout.OFDDoc;
import org.ofdrw.layout.element.Paragraph;
import org.ofdrw.layout.element.Img;

/** Synthetic fixture generator used only by repeatable component tests. */
public final class FixtureMain {
  private FixtureMain() {}

  public static void main(String[] args) throws Exception {
    if (args.length < 2 || args.length > 3) throw new IllegalArgumentException("usage: FixtureMain <output.ofd> <text> [image]");
    Path output = Path.of(args[0]).toAbsolutePath().normalize();
    Files.createDirectories(output.getParent());
    try (OFDDoc document = new OFDDoc(output)) {
      document.add(new Paragraph(args[1]).setFontSize(12.0));
      if (args.length == 3) document.add(new Img(Path.of(args[2]).toAbsolutePath().normalize()));
    }
  }
}
