<cfimport prefix="ui" taglib="/">
<cfparam name="form.kind" default="welcome">
<cfparam name="form.to" type="email">

<cfswitch expression="#form.kind#">
    <cfcase value="welcome">
        <cfset subject = "Welcome to the shop">
        <cfset template = "welcome">
    </cfcase>
    <cfcase value="reset,forgot" delimiters=",">
        <cfset subject = "Reset your password">
        <cfset template = "reset">
    </cfcase>
    <cfdefaultcase>
        <cfthrow message="Unknown mail kind: #form.kind#" type="MailError">
    </cfdefaultcase>
</cfswitch>

<cfmail to="#form.to#" from="shop@example.com" subject="#subject#" type="html">
    <ui:header title="#subject#" />
    <cfinclude template="mails/#template#.cfm">
    <p>Sent #dateFormat(now(), "yyyy-mm-dd")# at #timeFormat(now(), "short")#.</p>
    <cf_signature name="The Shop">
    <ui:footer>
        <a href="https://example.com/unsubscribe?to=#urlEncodedFormat(form.to)#">Unsubscribe</a>
    </ui:footer>
</cfmail>

<cflocation url="sent.cfm?kind=#form.kind#" addtoken="false">
