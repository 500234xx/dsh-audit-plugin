# 官方真实 RAR 测试原件

仅供组件测试，不进入产品运行资源。

- 来源：libarchive/libarchive，commit `7e9bfb0469afa0bb7362a56e79be87bedcb91946`。
- 原件：[test_read_format_rar_subblock.rar.uu](https://github.com/libarchive/libarchive/blob/7e9bfb0469afa0bb7362a56e79be87bedcb91946/libarchive/test/test_read_format_rar_subblock.rar.uu)。原始 UU 内容未修改，运行时解码。
- 期望：[test_read_format_rar.c 的 subblock 测试](https://github.com/libarchive/libarchive/blob/7e9bfb0469afa0bb7362a56e79be87bedcb91946/libarchive/test/test_read_format_rar.c#L130)，唯一 `test.txt`，20 字节 `test text document\r\n`。
- 许可：上游 BSD 两条款；保留同 commit 完整 COPYING 于 LIBARCHIVE-COPYING。该 fixture 无独立版权声明，按上游整体分发许可保留；测试源另注明 Tim Kientzle、Andres Mejia、Michihiro NAKAJIMA 版权与同样两条款。
- 此最小样例无中文文件名；不声称覆盖真实 RAR 中文、加密、多卷或损坏归档。
