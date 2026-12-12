"""Verify that the two UI specification formats ship the same content."""
import re
import unittest
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile


class UiDocumentTests(unittest.TestCase):
    def test_word_matches_markdown(self):
        source = Path(__file__).parent / 'docs' / '交我心-UI设计需求文档.md'
        md = source.read_text(encoding='utf-8')
        # The spec uses headings, inline links, image captions and simple tables.
        plain = re.sub(r'!?\[([^\]]+)\]\([^)]+\)', r'\1', md)
        plain = re.sub(r'^\| ---.*$|^#+ |\*\*|[|\x60]', '', plain, flags=re.M)
        with ZipFile(source.with_suffix('.docx')) as doc:
            def content(name):
                root = ElementTree.fromstring(doc.read(name))
                return '\n'.join(''.join(e.text or '' for e in para.iter() if e.tag.endswith('}t'))
                                 for para in root.iter() if para.tag.endswith('}p'))

            self.assertEqual(plain.split(), content('word/document.xml').split())
            version = re.search(r'^v\d+\.\d+ 评审稿', md, re.M).group()
            self.assertIn(version, content('word/header1.xml'))
            links = ElementTree.fromstring(doc.read('word/_rels/document.xml.rels'))
            self.assertCountEqual(re.findall(r'\]\((https://[^)]+)\)', md),
                                  [r.get('Target') for r in links if r.get('Type').endswith('/hyperlink')])
            media = [doc.read(p) for p in doc.namelist() if p.startswith('word/media/')]
            images = re.findall(r'\]\((ui/[^)]+)\)', md)
            self.assertEqual(len(images), len(media))
            for image in images:
                self.assertTrue((source.parent / image).read_bytes() in media, image)
