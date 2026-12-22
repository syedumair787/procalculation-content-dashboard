import unittest
from scripts.technical_seo_audit import Parser

class ParserTests(unittest.TestCase):
    def test_extracts_core_seo_signals(self):
        p = Parser()
        p.feed('<html lang="en"><head><title>Example page</title><meta name="description" content="A useful description"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="canonical" href="https://procalculation.io/example/"><link rel="alternate" hreflang="en" href="https://procalculation.io/example/"></head><body><h1>Main heading</h1><img src="a.png" alt="Example"><a href="/other/">Other</a><script type="application/ld+json">{}</script></body></html>')
        self.assertEqual(p.title.strip(), "Example page")
        self.assertEqual(p.lang, "en")
        self.assertTrue(p.viewport)
        self.assertEqual(p.canonical, "https://procalculation.io/example/")
        self.assertEqual(p.hreflang[0]["lang"], "en")
        self.assertEqual(p.h1[0], "Main heading")
        self.assertEqual(p.images, 1)
        self.assertEqual(p.missing_alt, 0)
        self.assertEqual(p.links, ["/other/"])
        self.assertEqual(len(p.schema_types), 1)

    def test_flags_missing_alt_and_captures_heading(self):
        p = Parser()
        p.feed('<html><body><h1>Heading <em>with emphasis</em></h1><img src="x.png"></body></html>')
        self.assertEqual(p.h1[0], "Heading with emphasis")
        self.assertEqual(p.missing_alt, 1)
        self.assertFalse(p.viewport)
        self.assertFalse(p.lang)

if __name__ == "__main__":
    unittest.main()
