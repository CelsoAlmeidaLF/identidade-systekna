"""Decodifica o QR Code de uma imagem (zxing-cpp + pillow). Usado por login-tela.mjs."""
import sys

import zxingcpp
from PIL import Image

found = zxingcpp.read_barcodes(Image.open(sys.argv[1]))
if len(found) != 1:
    sys.exit(f"{len(found)} códigos encontrados")
sys.stdout.write(found[0].text)
