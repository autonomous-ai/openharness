# Seeed parts

Two components of Seeed Studio's SenseCAP Watcher firmware, vendored unmodified:

- **Repository:** https://github.com/Seeed-Studio/SenseCAP-Watcher-Firmware
- **Commit:** `8e37f7ccd3d836bb99f483e0f6e74e8252406644`
- **Parts:** `sscma_client` (the Himax camera's client) and `esp_io_expander_pca95xx_16bit` (the I/O expander), each
  copied from that commit's `components/` folder.
- **License:** Apache-2.0; the full text is in each part's `license.txt`.
- **Pins:** the pin numbers in `main/board/eye_pins.h` come from that commit's
  `components/sensecap-watcher/include/sensecap-watcher.h`.

**The rule:** a change to a part is a new pin (a new commit, its files copied whole and this table rewritten), never
an edit. `scripts/check_seeed.py` fails when a file under this folder differs from the table, is missing, or is not
in it.

| path | sha256 |
| --- | --- |
| esp_io_expander_pca95xx_16bit/CMakeLists.txt | 8d2fabd8243a6bedd444d06b43539be1de1255a12ff2056014e4d519f26d3947 |
| esp_io_expander_pca95xx_16bit/README.md | 48ced1e59e052c2fb772d155d99d5345537f00d7f233aa314e827605db4cfb94 |
| esp_io_expander_pca95xx_16bit/esp_io_expander_pca95xx_16bit.c | ead488e9bf6ff1935b71b0c6a7c86fab2bca01b05b03d399f78337595f003995 |
| esp_io_expander_pca95xx_16bit/idf_component.yml | 4d96386eee35ac89f971a8edb1649255318b4e8fed7bbe97736e804a8d6e70e7 |
| esp_io_expander_pca95xx_16bit/include/esp_io_expander_pca95xx_16bit.h | dbe5e7baeb215b7e964bdb232513aba5950a91d14e99f325d6ed25cb4fc05f55 |
| esp_io_expander_pca95xx_16bit/license.txt | c0ce83e35fe5d08830446c0921d094bc561566f09debe1946fa9ad89106eea8d |
| sscma_client/CMakeLists.txt | 788e85ae6fd97d814bc763b265c7febfc5b439289cc011874d2a894501ff2d32 |
| sscma_client/README.md | 63f416e55e394f953645d05cbc907a70f2c18f8f4612f8cf907f245e9dde88c6 |
| sscma_client/idf_component.yml | b9b421206a63f81f09f9be47dacb2dfed8523c42f53ff8e979c4bb2fa5961726 |
| sscma_client/include/sscma_client.h | b24611302baeff2b6342f17a67596c72123f742833e1e8b760c5e21007773e95 |
| sscma_client/include/sscma_client_commands.h | 43bb21048584ee77d15cfe00fddf7742994f4e16eeb84bb215d22ef3ad6f488d |
| sscma_client/include/sscma_client_flasher.h | 94497dd41e9c6d459f8d6116916edec4cc98ba3098fda8cdce10e31558469f9f |
| sscma_client/include/sscma_client_io.h | 6f32d32f8d528e87645c0febaf6927e38b5b65ab00300767d58993b655991580 |
| sscma_client/include/sscma_client_ops.h | 13178c0480a5a91941af1cdc7280080bf84104e290737a480aed76b2a76a0703 |
| sscma_client/include/sscma_client_types.h | 133ece18c05ca06292cff123355f6d2ec8c7e8fd296d0efe6f52536f82972b32 |
| sscma_client/interface/sscma_client_flasher_interface.h | f9469993aadde2e01f5a8c69ba696108a47e8c79657d3ff8426b8808427d0847 |
| sscma_client/interface/sscma_client_io_interface.h | 732a0b3f1479dd2bc8f35b14a71053eae5d1009dd68d8e07b582be5ef4425d61 |
| sscma_client/license.txt | cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30 |
| sscma_client/src/sscma_client_flasher.c | caf9efef1368c5adf26877295bf927bf9d0941338db24380b2af95f80c0ca680 |
| sscma_client/src/sscma_client_flasher_we2_spi.c | 54a16e124fd97f11943afbd5a251d9eb07065079d5a3b95f34c279695e870106 |
| sscma_client/src/sscma_client_flasher_we2_uart.c | ac302843861e5a1a055be49bf03ce5f30d9d472452158cc51b60893c9694c797 |
| sscma_client/src/sscma_client_io.c | 81d66fdd77c2bfebb9364fe3e66ef5755e474293bd6ccc24a554770700fcc0c1 |
| sscma_client/src/sscma_client_io_i2c.c | 7f5395a0540beb6af2b68fadb316160e65935a04fd51b0bec3c1aab59c9a7746 |
| sscma_client/src/sscma_client_io_spi.c | e852c916d719cd41638c4f50b08e0299e7283a97b13089c999ee132742c0b6f2 |
| sscma_client/src/sscma_client_io_uart.c | ed583c4172da357ab0f236aa9fb54bb187f2742c01cbcb8f7c69ecc406781220 |
| sscma_client/src/sscma_client_ops.c | 8a98e651dd8c9e160a092e7261809708f1d9fa828614f5e78926a939052101f7 |
