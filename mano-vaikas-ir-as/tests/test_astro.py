import unittest
from datetime import date, time
from astro import age, utc_local, chart, synastry
class Tests(unittest.TestCase):
    def test_exact_ages(self):
        for years in (2,4,7,10,12,16,25):
            self.assertEqual(age(date(2026-years,12,7),date(2026,12,7))["years"],years)
            self.assertEqual(age(date(2026-years,12,8),date(2026,12,7))["years"],years-1)
    def test_dst(self):
        with self.assertRaises(ValueError): utc_local(date(2026,3,29),time(3,30),"Europe/Vilnius")
        with self.assertRaises(ValueError): utc_local(date(2026,10,25),time(3,30),"Europe/Vilnius")
    def test_unknown(self):
        p={"date":"2016-06-01","time":"","place":{"timezone":"Europe/Vilnius","latitude":54.6872,"longitude":25.2797}}
        c=chart(p)
        self.assertIsNone(c["houses"])
        self.assertTrue(all("longitude" not in v for v in c["planets"].values()))
        self.assertEqual(synastry(c,c)["aspects"],[])
if __name__=="__main__": unittest.main()
