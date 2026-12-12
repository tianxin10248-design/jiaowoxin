import json
import tempfile
import unittest
from pathlib import Path
from model_settings import load_model_config, DEFAULT_BASE_URL, DEFAULT_MODEL

class ModelSettingsTests(unittest.TestCase):
    def test_default_has_no_embedded_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            c=load_model_config(Path(tmp)/'missing.json', {})
        self.assertEqual(c,{'base_url':DEFAULT_BASE_URL,'model':DEFAULT_MODEL,'key':''})

    def test_private_config_survives_reload(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'model.json';p.write_text(json.dumps({'key':'test-only-key'}))
            p.chmod(0o600)
            self.assertEqual(load_model_config(p,{}),load_model_config(p,{}))
            self.assertEqual(load_model_config(p,{})['key'],'test-only-key')

    def test_deployment_environment_overrides_private_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'model.json';p.write_text(json.dumps({'key':'old-test-key'}))
            p.chmod(0o600)
            c=load_model_config(p,{'LLM_API_KEY':'new-test-key','LLM_MODEL':'qwen'})
            self.assertEqual(c['key'],'new-test-key');self.assertEqual(c['model'],'qwen')

    def test_empty_launcher_variables_keep_saved_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'model.json';p.write_text(json.dumps({'key':'test-only-key'}))
            p.chmod(0o600)
            self.assertEqual(load_model_config(p,{'LLM_API_KEY':'','LLM_MODEL':''})['model'],DEFAULT_MODEL)
            self.assertEqual(load_model_config(p,{'LLM_API_KEY':'   '})['key'],'test-only-key')

if __name__=='__main__': unittest.main()
