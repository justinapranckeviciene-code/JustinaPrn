import unittest
from app import app
class AppTests(unittest.TestCase):
    def setUp(self): self.client=app.test_client()
    def test_page(self):
        r=self.client.get("/")
        self.assertEqual(r.status_code,200)
        self.assertIn("29,99".encode(),r.data)
    def test_numeric_birth_inputs(self):
        page=self.client.get("/").get_data(as_text=True)
        self.assertEqual(page.count('name="date" inputmode="numeric"'),2)
        self.assertEqual(page.count('name="time" inputmode="numeric"'),2)
        self.assertNotIn('type="date"',page)
        self.assertNotIn('type="time"',page)
    def test_checkout_closed(self):
        self.assertEqual(self.client.post("/api/checkout").status_code,503)
    def test_health(self):
        self.assertFalse(self.client.get("/health").json["sales_enabled"])
    def test_unauthorized_report(self):
        self.assertEqual(self.client.get("/api/staging/order/unknown/report").status_code,403)
    def test_local_city(self):
        r=self.client.get("/api/places?q=Vilnius&country=LT")
        self.assertEqual(r.status_code,200)
        self.assertTrue(r.json[0]["token"])
if __name__=="__main__": unittest.main()
