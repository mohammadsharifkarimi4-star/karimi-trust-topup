export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    return res.status(405).json({
      ok: false,
      stage: 'validation',
      error: 'متد درخواست مجاز نیست (فقط POST پشتیبانی می‌شود).'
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
        error: 'بسته‌ها فقط برای اپراتورهای AWCC، Atoma و Etisalat فعال هستند.'
      });
    }

    const proxyBase = String(
      process.env.PROXY_BASE_URL ||
      process.env.IIMOBILE_PROXY_URL ||
      process.env.PROXY_URL ||
      'http://161.97.150.196:1001'
    )
      .trim()
      .replace(/\/+$/, '');

    const rawApiBase = String(
      process.env.IIMOBILE_API_BASE ||
      process.env.IIMOBILE_API_BASE_URL ||
      process.env.PROVIDER_API_BASE_URL ||
      'https://recharge-apis.iimobile.af/v1/apis'
    )
      .trim()
      .replace(/\/+$/, '');

    const apiBase = rawApiBase.endsWith('/v1/apis') ? rawApiBase : `${rawApiBase}/v1/apis`;

    const envToken = String(
      process.env.IIMOBILE_JWT_TOKEN ||
      process.env.IIMOBILE_TOKEN ||
      process.env.IIMOBILE_API_KEY ||
      process.env.IIMOBILE_API_TOKEN ||
      process.env.PROVIDER_API_TOKEN ||
      ''
    )
      .trim()
      .replace(/^Bearer\s+/i, '')
      .trim();

    const reqAuth = String(req.headers?.authorization || '').trim();
    const rawReqAuth = reqAuth.replace(/^Bearer\s+/i, '').trim();
    const authHeaderValue = rawReqAuth || envToken;

    const sendThroughProxy = async (endpointPath, payloadObj) => {
      const normalizedPath = String(endpointPath || '')
        .replace(/^\/+/, '')
        .replace(/^v1\/apis\//i, '');
      const targetUrl = `${apiBase}/${normalizedPath}`;
      const finalUrl = `${proxyBase}/?url=${encodeURIComponent(targetUrl)}`;

      const headers = {
        'Content-Type': 'application/json',
        'x-target-url': targetUrl
      };

      if (authHeaderValue) {
        headers['Authorization'] = authHeaderValue.startsWith('Bearer ')
          ? authHeaderValue
          : `Bearer ${authHeaderValue}`;
      }

      const r = await fetch(finalUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payloadObj),
        signal: AbortSignal.timeout(20000)
      });

      const rawText = await r.text();
      let parsed = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch (_) {
        parsed = { rawText };
      }

      return { ok: r.ok, status: r.status, rawText, data: parsed, targetUrl };
    };

    function parseFiniteNumber(val) {
      if (val === null || val === undefined || val === '') return null;
      const n = Number(String(val).replace(/,/g, '').trim());
      return Number.isFinite(n) ? n : null;
    }

    function extractPricingFields(obj) {
      const root = (obj && typeof obj === 'object') ? obj : {};
      const nested = (root.data && typeof root.data === 'object') ? root.data : root;

      const loan = parseFiniteNumber(
        nested.loan ?? nested.loanAmount ?? nested.loan_amount ?? nested.outstanding_loan ??
        root.loan ?? root.loanAmount ?? root.loan_amount
      );
      const finalAmount = parseFiniteNumber(
        nested.finalAmount ?? nested.final_amount ??
        root.finalAmount ?? root.final_amount
      );

      return {
        loan: loan !== null ? loan : 0,
        finalAmount: finalAmount !== null && finalAmount > 0 ? finalAmount : null
      };
    }

    function flattenCompanyBundles(rawObj, opName) {
      const rootGroups = Array.isArray(rawObj?.bundles)
        ? rawObj.bundles
        : (Array.isArray(rawObj?.data?.bundles)
            ? rawObj.data.bundles
            : (Array.isArray(rawObj?.data) ? rawObj.data : []));

      const flatList = [];
      for (const group of rootGroups) {
        if (!group || typeof group !== 'object') continue;
        const groupName = String(group.name || group.category || group.title || '').trim();
        if (Array.isArray(group.plans)) {
          for (const plan of group.plans) {
            if (!plan || typeof plan !== 'object') continue;
            flatList.push({
              id: String(plan.id ?? plan.bundle_id ?? plan.code ?? ''),
              bundle_id: String(plan.id ?? plan.bundle_id ?? plan.code ?? ''),
              title: String(plan.title ?? plan.name ?? plan.bundle_name ?? 'بسته').trim(),
              desc: String(plan.desc ?? plan.description ?? '').trim(),
              validity: String(plan.validity ?? '').trim(),
              period: String(plan.subheader ?? plan.validity ?? '').trim(),
              category: groupName || String(plan.category ?? '').trim(),
              price: Number(plan.price ?? 0) || 0,
              tprice: Number(plan.tprice ?? plan.price ?? 0) || 0,
              operator: opName
            });
          }
        } else {
          flatList.push({
            ...group,
            id: String(group.id ?? group.bundle_id ?? group.code ?? ''),
            bundle_id: String(group.id ?? group.bundle_id ?? group.code ?? ''),
            title: String(group.title ?? group.name ?? 'بسته').trim(),
            operator: opName
          });
        }
      }
      return flatList;
    }

    if (action === 'list') {
      const listRes = await sendThroughProxy('/v1/api/bundles', {
        operator,
        lang: String(body.lang || 'en').trim().toLowerCase()
      });
      const listData = listRes.data || {};
      const bundles = flattenCompanyBundles(listData, operator);

      if (!listRes.ok) {
        return res.status(400).json({
          ok: false,
          stage: 'bundles_list',
          company_message: listData.msg || listData.message || listData.error || listRes.rawText || 'Failed to load bundles',
          targetUrl: listRes.targetUrl,
          raw: listData
        });
      }

      return res.status(200).json({
        ok: true,
        operator,
        bundles,
        targetUrl: listRes.targetUrl,
        raw: listData
      });
    }

    if (action === 'initiate') {
      const phone = String(body.phone || '').replace(/\D/g, '');
      const bundleId = String(body.bundle_id || '').trim();

      if (!phone || !bundleId) {
        return res.status(400).json({
          ok: false,
          stage: 'validation',
          error: 'شماره تماس یا شناسه بسته معتبر نیست.'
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

      const pricing = extractPricingFields(initData);

      return res.status(200).json({
        ok: true,
        status: initStatus,
        txid: txId,
        loan: pricing.loan,
        finalAmount: pricing.finalAmount,
        company_message: initData.msg || initData.message || 'Initiate bundle succeeded',
        initiate_raw: initData
      });
    }

    if (action === 'buy') {
      const phone = String(body.phone || '').replace(/\D/g, '');
      const bundleId = String(body.bundle_id || '').trim();

      if (!phone || !bundleId) {
        return res.status(400).json({
          ok: false,
          stage: 'validation',
          error: 'شماره تماس یا شناسه بسته معتبر نیست.'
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

      const initPricing = extractPricingFields(initData);

      const execPayload = { operator };
      if (txId) {
        execPayload.txnid = /^\d+$/.test(txId) && Number(txId) <= Number.MAX_SAFE_INTEGER
          ? Number(txId)
          : txId;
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

      const execPricing = extractPricingFields(execData);
      const resolvedFinalAmount = execPricing.finalAmount ?? initPricing.finalAmount ?? null;
      const resolvedLoan = execPricing.loan > 0 ? execPricing.loan : initPricing.loan;

      if (execRes.ok && (execStatus === '1' || execStatus === '2')) {
        return res.status(200).json({
          ok: true,
          status: execStatus,
          txid: finalTxId,
          loan: resolvedLoan,
          finalAmount: resolvedFinalAmount,
          tprice: resolvedFinalAmount ?? body.tprice ?? null,
          company_message: execData.msg || execData.message || 'Bundle executed successfully',
          execute_raw: execData
        });
      }

      return res.status(400).json({
        ok: false,
        stage: 'execute',
        txid: finalTxId,
        loan: resolvedLoan,
        finalAmount: resolvedFinalAmount,
        company_message: execData.msg || execData.message || execData.error || execRes.rawText || 'Execute bundle failed',
        execute_raw: execData
      });
    }

    return res.status(400).json({
      ok: false,
      stage: 'action',
      error: 'Unsupported action. Use list, initiate, or buy.'
    });
  } catch (err) {
    const isTimeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    const msg = isTimeout
      ? 'پاسخ‌گویی پروکسی یا سرویس مقصد زمان‌بر شد (تایم‌اوت).'
      : (err && err.message ? err.message : 'Unexpected server error');

    return res.status(isTimeout ? 504 : 500).json({
      ok: false,
      stage: isTimeout ? 'transport' : 'server_exception',
      error: msg
    });
  }
}
