"""Verify that the two UI specification formats ship the same content."""
import re
import struct
import unittest
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile


SOURCE = Path(__file__).parent / 'docs' / '交我心-UI设计需求文档.md'
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'


def text(element):
    return ''.join(node.text or '' for node in element.iter(W + 't'))


class UiDocumentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.md = SOURCE.read_text(encoding='utf-8')
        cls.doc = ZipFile(SOURCE.with_suffix('.docx'))
        cls.addClassCleanup(cls.doc.close)
        cls.body = ElementTree.fromstring(cls.doc.read('word/document.xml'))
        rels = ElementTree.fromstring(cls.doc.read('word/_rels/document.xml.rels'))
        cls.links = {r.get('Id'): r.get('Target') for r in rels if r.get('Type').endswith('/hyperlink')}
        cls.images = {r.get('Id'): r.get('Target') for r in rels if r.get('Type').endswith('/image')}

    def test_word_matches_markdown(self):
        # The spec uses headings, inline links, image captions and simple tables.
        plain = re.sub(r'!?\[([^\]]+)\]\([^)]+\)', r'\1', self.md)
        plain = re.sub(r'^\| ---.*$|^#+ |\*\*|[|\x60]', '', plain, flags=re.M)
        body = '\n'.join(text(p) for p in self.body.iter(W + 'p'))
        self.assertEqual(plain.split(), body.split())

    def test_header(self):
        header = text(ElementTree.fromstring(self.doc.read('word/header1.xml')))
        title = self.md.splitlines()[0].removeprefix('# ')
        version = re.search(r'^v\d+\.\d+ 评审稿', self.md, re.M).group()
        self.assertIn(title, header)
        self.assertIn(version, header)

    def test_links_in_reading_order(self):
        expected = re.findall(r'\[([^\]]+)\]\((https://[^)]+)\)', self.md)
        actual = [(text(link), self.links[link.get(R + 'id')]) for link in self.body.iter(W + 'hyperlink')]
        self.assertEqual(len(expected), 11)
        self.assertCountEqual(self.links.values(), [url for _, url in expected])
        self.assertEqual(actual, expected)

    def test_illustrations_in_reading_order(self):
        images = re.findall(r'!\[[^\]]+\]\((ui/[^)]+)\)', self.md)
        drawings = list(self.body.iter(W + 'drawing'))
        media = [path for path in self.doc.namelist() if path.startswith('word/media/')]
        self.assertEqual(len(images), 3)
        self.assertEqual(len(drawings), len(images))
        self.assertEqual(len(media), len(images))
        widths = set()
        for image, drawing in zip(images, drawings):
            data = (SOURCE.parent / image).read_bytes()
            rid = drawing.find('.//{*}blip').get(R + 'embed')
            self.assertTrue(data == self.doc.read('word/' + self.images[rid]), image)
            extent = drawing.find('.//{*}extent')
            width, height = int(extent.get('cx')), int(extent.get('cy'))
            self.assertGreater(min(width, height), 0, image)
            widths.add(width)
            # Baseline and progressive JPEG frame headers store height before width.
            frame = re.search(rb'\xff[\xc0\xc2]...(.{4})', data, re.S)
            self.assertIsNotNone(frame, image)
            h, w = struct.unpack('>HH', frame.group(1))
            self.assertAlmostEqual(height, width * h / w, delta=1, msg=image)
        self.assertEqual(len(widths), 1, widths)

    def test_review_table_formatting(self):
        styles = ElementTree.fromstring(self.doc.read('word/styles.xml'))
        style = styles.find(f"{W}style[@{W}styleId='TableText']")
        self.assertEqual(style.find(f'{W}rPr/{W}sz').get(W + 'val'), '22')  # half-points
        headings = {'检查方法', '当前表现与依据', '设计决定'}
        found = []
        for table in self.body.iter(W + 'tbl'):
            header, *rows = table.findall(W + 'tr')
            labels = [text(cell) for cell in header.findall(W + 'tc')]
            if len(labels) < 2 or labels[1] not in headings:
                continue
            found.append(labels[1])
            self.assertTrue(rows, labels)
            for row in rows:
                first, second, *_ = row.findall(W + 'tc')
                with self.subTest(item=text(first)):
                    for p in first.iter(W + 'p'):
                        self.assertEqual(p.find(f'{W}pPr/{W}pStyle').get(W + 'val'), 'TableText')
                    self.assertIsNone(first.find('.//' + W + 'sz'))
                    self.assertEqual(second.find(f'{W}tcPr/{W}vAlign').get(W + 'val'), 'top')
        self.assertCountEqual(found, headings)
