from test_api_and_seed import _login, test_client_and_session


def test_pregnancy_preview_is_supervisor_read_only(test_client_and_session) -> None:
    client, _ = test_client_and_session
    path = "/api/v1/pregnant-women"
    assert client.get(path).status_code == 401
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    assert client.get(path, headers=worker).status_code == 403
    assert client.get(path, headers=supervisor).json() == []
    assert client.get(f"{path}/unknown", headers=supervisor).status_code == 404
    assert client.patch(f"{path}/unknown", headers=supervisor, json={}).status_code == 405
