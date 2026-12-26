import unittest

from engine.evaluator import assess_claims


class EvidenceRoles(unittest.TestCase):
    def test_qualifiers_units_and_roles(self):
        examples = [
            ("The sample weighs 3 kg.", "The sample weighs 3000 grams.", "supported"),
            ("The sample weighs 3 kg.", "The sample weighs 3 grams.", "contradicted"),
            ("The reading was minus 7 degrees Celsius.", "The reading was +7 degrees Celsius.", "contradicted"),
            ("Shipments doubled.", "Shipments doubled due to lower fees.", "unsupported"),
            ("Shipments doubled due to lower fees.", "Shipments doubled due to lower fees.", "supported"),
            ("Team A earned 9 points. Team B earned 4 points.", "Team A earned 4 points.", "contradicted"),
            ("The event hosted 9 teams and 4 sponsors.", "The event hosted 4 teams and 9 sponsors.", "contradicted"),
            ("Registration runs from May 2, 2024 to May 9, 2024.", "Registration runs from May 9, 2024 to May 2, 2024.", "contradicted"),
        ]
        for source, claim, expected in examples:
            with self.subTest(claim=claim, source=source):
                result = assess_claims(claim, [{"id": "ref", "title": "Reference", "content": source}])
                self.assertEqual(result[0]["verdict"], expected)
