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
        self.assertEqual(page.count(' inputmode="numeric"'),4)
        self.assertNotIn('type="date"',page)
        self.assertNotIn('type="time"',page)
    def test_checkout_closed(self):
        self.assertEqual(self.client.post("/api/checkout").status_code,503)
    def test_health(self):
        self.assertFalse(self.client.get("/health").json["sales_enabled"])
    def test_unauthorized_report(self):
        self.assertEqual(self.client.get("/api/staging/order/unknown/report").status_code,403)
    def test_country_names(self):
        for name in ("Lietuva","lIetuva","Lithuania","LT"):
            self.assertEqual(self.client.get("/api/places",query_string={"q":"Vilnius","country":name}).status_code,200)
            self.assertTrue(self.client.get("/api/places",query_string={"q":"Vilnius","country":name}).json[0]["token"])
    def test_sample(self):
        data={"mother":{"name":"Milda","date":"1990-02-15","time":"08:50","city":"Vilnius","country":"Lietuva"},"child":{"name":"Ieva","date":"2016-06-18","time":"08:44","city":"Vilnius","country":"Lietuva"},"issues":[],"synthetic_data_confirmed":True}
        r=self.client.post("/api/sample",json=data)
        self.assertEqual(r.status_code,200)
        self.assertEqual(len(r.json["sections"]),15)
        self.assertEqual(len(r.json["dialogues"]),10)
        self.assertEqual(self.client.post("/api/sample",json={}).status_code,400)
    def test_server_rendered_analysis(self):
        data={"mother_name":"Milda","mother_date":"19900215","mother_time":"0850","mother_city":"Vilnius","mother_country":"Lietuva","child_name":"Ieva","child_date":"20160618","child_time":"0844","child_city":"Vilnius","child_country":"Lietuva","authority":"on"}
        r=self.client.post("/analysis",data=data)
        self.assertEqual(r.status_code,200)
        page=r.get_data(as_text=True)
        self.assertIn("Milda ir Ieva",page)
        self.assertIn('id="skyrius-15"',page)
        self.assertIn("Pabandyk:",page)
        self.assertNotIn("Ką sužinosi apie save ir savo vaiką?",page)
        data["child_date"]="invalid"
        error=self.client.post("/analysis",data=data)
        self.assertEqual(error.status_code,400)
        self.assertIn('value="Milda"',error.get_data(as_text=True))
    def test_local_city(self):
        r=self.client.get("/api/places?q=Vilnius&country=LT")
        self.assertEqual(r.status_code,200)
        self.assertTrue(r.json[0]["token"])
if __name__=="__main__": unittest.main()
