import unittest

from benchmarks.run_benchmark import quality_failures


class QualityGateTests(unittest.TestCase):
    def test_thresholds(self):
        for accuracy, f1, recall, expected in [
            (0.90, 0.85, 0.50, 0),
            (0.8999, 0.85, 0.50, 1),
            (0.90, 0.8499, 0.50, 1),
            (0.90, 0.85, 0.4999, 1),
            (0.8, 0.7, 0.4, 3),
        ]:
            with self.subTest(accuracy=accuracy, f1=f1, recall=recall):
                metrics = dict(accuracy=accuracy, macro_f1=f1,
                               per_class={"unsupported": {"recall": recall}})
                self.assertEqual(len(quality_failures(metrics)), expected)
