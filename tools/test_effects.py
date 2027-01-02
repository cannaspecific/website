import unittest
from evaluate_effects import components, session_scores


class Checks(unittest.TestCase):
    def test_indirect_overlap(self):
        rows = [dict(participant=p,batch=b) for p,b in [('a','x'),('b','x'),('b','y'),('c','y')]]
        self.assertEqual(len(set(components(rows))), 1)

    def test_synthetic_only(self):
        rows = [dict(participant=str(i),batch=str(i//2),route=route,form='synthetic',
                     minutes=60,baseline=2,rating=2+i%5,exposure_mg=i%8,
                     prior_use='test',co_use='none',uncertainty='synthetic',
                     thc=i%7,cbd=1,myrcene=1,limonene=1)
                for i in range(110) for route in ('oral','smoked','vaporized')]
        result = session_scores(rows)
        self.assertEqual(len(result),3)
        for scores in result.values():
            self.assertEqual(len(scores),3)
            self.assertEqual(scores[0][1:3], [110,55])
        self.assertFalse(any(session_scores(rows[:30]).values()))
        self.assertFalse(session_scores([dict(row, thc=None) for row in rows]))


if __name__ == "__main__":
    unittest.main()
