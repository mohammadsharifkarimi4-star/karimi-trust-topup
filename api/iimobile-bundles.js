export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    return res.status(405).json({
      ok: false,
      error: 'Method not allowed. Use POST.'
    });
  }

  try {
    const body = typeof req.body === 'string'
      ? JSON.parse(req.body || '{}')
      : (req.body || {});

    const action = String(body.action || 'list').trim().toLowerCase();
    const operator = String(body.operator || '').trim().toLowerCase();

    const allowedBundleOperators = ['awcc', 'atoma', 'etisalat'];
    if (!allowedBundleOperators.includes(operator)) {
      return res.status(400).json({
        ok: false,
        stage: 'operator_restriction',
        error: 'Bundles are only supported for AWCC, Atoma, and Etisalat.'
      });
    }

    const proxyBaseUrl = (
      process.env.IIMOBILE_PROXY_URL ||
      process.env.PROXY_URL ||
      process.env.IIMOBILE_API_BASE_URL ||
      process.env.PROVIDER_API_BASE_URL ||
      ''
    ).trim().replace(/\/+$/, '');

    const providerToken = (
      process.env.IIMOBILE_API_TOKEN ||
      process.env.PROVIDER_API_TOKEN ||
      ''
    ).trim();

    if (!proxyBaseUrl) {
      return res.status(500).json({
        ok: false,
        stage: 'proxy_config',
        error: 'Proxy / provider URL is not configured in Vercel environment variables.'
      });
    }

    const sendThroughProxy = async (suffix, payloadObj) => {
      const hasV1Apis = /\/v1\/apis$/i.test(proxyBaseUrl);
      const targetUrl = hasV1Apis
        ? `${proxyBaseUrl}${suffix}`
        : `${proxyBaseUrl}/v1/apis${suffix}`;

      const finalUrl = `${proxyBaseUrl}/?url=${encodeURIComponent(targetUrl)}`;

      const headers = {
        'Content-Type': 'application/json',
        'x-target-url': targetUrl
      };

      if (providerToken) {
        headers['Authorization'] = providerToken.startsWith('Bearer ')
          ? providerToken
          : `Bearer ${providerToken}`;
      }

      const r = await fetch(finalUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payloadObj)
      });

      const rawText = await r.text();
      let parsed = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch (_) {
        parsed = { rawText };
      }

      return { ok: r.ok, status: r.status, rawText, data: parsed };
    };

    if (action === 'list') {
      const listRes = await sendThroughProxy('/v1/api/bundles', { operator });
      const listData = listRes.data || {};
      const bundles = Array.isArray(listData.bundles)
        ? listData.bundles
        : (Array.isArray(listData.data?.bundles)
            ? listData.data.bundles
            : (Array.isArray(listData.data) ? listData.data : []));

      if (!listRes.ok) {
        return res.status(400).json({
          ok: false,
          stage: 'bundles_list',
          company_message: listData.msg || listData.message || listData.error || listRes.rawText || 'Failed to load bundles',
          raw: listData
        });
      }

      return res.status(200).json({
        ok: true,
        operator,
        bundles,
        raw: listData
      });
    }

    if (action === 'buy') {
      const phone = String(body.phone || '').replace(/\D/g, '');
      const bundleId = String(body.bundle_id || '').trim();

      if (!phone || !bundleId) {
        return res.status(400).json({
          ok: false,
          stage: 'validation',
          error: 'Invalid phone or bundle_id.'
        });
      }

      const initRes = await sendThroughProxy('/v1/api/initiate-transaction', {
        operator,
        phone,
        bundle_id: bundleId
      });

      const initData = initRes.data || {};
      const initStatus = String(initData.status ?? initData.data?.status ?? '');
      const txId = String(
        initData.txid ||
        initData.txnid ||
        initData.transaction_id ||
        initData.data?.txid ||
        initData.data?.txnid ||
        ''
      ).trim();

      if (!initRes.ok || initStatus === '0') {
        return res.status(400).json({
          ok: false,
          stage: 'initiate',
          company_message: initData.msg || initData.message || initData.error || initRes.rawText || 'Initiate bundle failed',
          initiate_raw: initData
        });
      }

      const execPayload = { operator };
      if (txId) {
        execPayload.txnid = Number.isNaN(Number(txId)) ? txId : Number(txId);
      }

      const execRes = await sendThroughProxy('/v1/api/execute-transaction', execPayload);
      const execData = execRes.data || {};
      const execStatus = String(execData.status ?? execData.data?.status ?? '');
      const finalTxId = String(
        execData.txid ||
        execData.txnid ||
        execData.transaction_id ||
        txId ||
        ''
      ).trim();

      if (execRes.ok && (execStatus === '1' || execStatus === '2')) {
        return res.status(200).json({
          ok: true,
          status: execStatus,
          txid: finalTxId,
          tprice: body.tprice ?? null,
          company_message: execData.msg || execData.message || 'Bundle executed successfully',
          execute_raw: execData
        });
      }

      return res.status(400).json({
        ok: false,
        stage: 'execute',
        txid: finalTxId,
        company_message: execData.msg || execData.message || execData.error || execRes.rawText || 'Execute bundle failed',
        execute_raw: execData
      });
    }

    return res.status(400).json({
      ok: false,
      stage: 'action',
      error: 'Unsupported action. Use list or buy.'
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      stage: 'server_exception',
      error: err && err.message ? err.message : 'Unexpected server error'
    });
  }
}
