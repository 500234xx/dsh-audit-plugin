/*
 * Derived from OFDRW 2.4.0 CommonUtil.java (Apache-2.0).
 * This narrow replacement deliberately exposes only the AWT image-rendering
 * contract, so loading it cannot pull the unused iText PDF API into memory.
 */
package org.ofdrw.converter.utils;

public final class CommonUtil {
  private CommonUtil() {}

  public static double dpiToPpm(int dpi) {
    return (0.01d / 0.254d) * dpi;
  }
}
